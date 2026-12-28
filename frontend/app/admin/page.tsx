'use client';

import { FormEvent, useEffect, useRef, useState } from 'react';
import { loadSession, SERVER_URL } from '@/lib/config';
import { StatsSnapshot } from '@/lib/types';

type StreamStatus = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'error';
interface Point {
  t: number;
  mpm: number;
  users: number;
}

const HISTORY_POINTS = 90;
const ADMIN_KEY_STORE = 'livechat.adminKey';

export default function AdminDashboard() {
  const [key, setKey] = useState('');
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [status, setStatus] = useState<StreamStatus>('idle');
  const [error, setError] = useState('');
  const [stats, setStats] = useState<StatsSnapshot | null>(null);
  const [history, setHistory] = useState<Point[]>([]);
  const [updates, setUpdates] = useState(0);
  const sourceRef = useRef<EventSource | null>(null);

  useEffect(() => {
    let saved = '';
    try {
      saved = sessionStorage.getItem(ADMIN_KEY_STORE) ?? '';
    } catch {
      /* ignore */
    }
    setKey(saved || loadSession()?.adminKey || '');
  }, []);

  // ---------- open the SSE stream with EventSource ----------
  useEffect(() => {
    if (!activeKey) return;
    setStatus('connecting');
    const es = new EventSource(`${SERVER_URL}/stats/stream?key=${encodeURIComponent(activeKey)}`);
    sourceRef.current = es;

    es.onopen = () => setStatus('live');
    es.onmessage = (ev: MessageEvent<string>) => {
      const snap = JSON.parse(ev.data) as StatsSnapshot;
      setStats(snap);
      setUpdates((n) => n + 1);
      setHistory((prev) =>
        [...prev, { t: Date.parse(snap.generatedAt), mpm: snap.messagesPerMinute, users: snap.connectedUsers }].slice(-HISTORY_POINTS),
      );
      setStatus('live');
    };
    // EventSource reconnects by itself (e.g. while the server restarts).
    es.onerror = () => setStatus(es.readyState === EventSource.CLOSED ? 'error' : 'reconnecting');

    return () => {
      es.close();
      sourceRef.current = null;
    };
  }, [activeKey]);

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const k = key.trim();
    if (!k) return setError('Enter the admin key.');
    // EventSource cannot report HTTP status codes, so check the key with one normal request first.
    try {
      const res = await fetch(`${SERVER_URL}/stats?key=${encodeURIComponent(k)}`);
      if (res.status === 401) return setError('Wrong admin key.');
      if (!res.ok) return setError(`Server answered ${res.status}.`);
    } catch {
      return setError(`Cannot reach the server at ${SERVER_URL}. Is the backend running?`);
    }
    try {
      sessionStorage.setItem(ADMIN_KEY_STORE, k);
    } catch {
      /* ignore */
    }
    setHistory([]);
    setActiveKey(k);
  };

  if (!activeKey) {
    return (
      <main className="center-page">
        <form className="card join-card" onSubmit={connect}>
          <h1>Admin dashboard</h1>
          <p className="muted">Live statistics streamed from the NestJS server over Server-Sent Events.</p>
          <label>
            Admin key
            <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="ADMIN_KEY" autoFocus />
          </label>
          {error && <p className="error">{error}</p>}
          <button className="primary" type="submit">
            Open dashboard
          </button>
        </form>
      </main>
    );
  }

  const maxRoomOnline = Math.max(1, ...(stats?.rooms.map((r) => r.online) ?? [1]));

  return (
    <main className="dashboard">
      <div className="dash-header">
        <div>
          <h1>Live statistics</h1>
          <p className="muted small">
            Source: <code>GET {SERVER_URL}/stats/stream</code> (text/event-stream) · {updates} updates received
            {stats && <> · last update {new Date(stats.generatedAt).toLocaleTimeString()}</>}
          </p>
        </div>
        <div className="header-actions">
          <span className={`status ${status === 'live' ? 'connected' : status === 'error' ? 'disconnected' : 'connecting'}`}>
            {status}
          </span>
          <button onClick={() => setActiveKey(null)}>Disconnect</button>
        </div>
      </div>

      {!stats ? (
        <p className="muted">Waiting for the first event…</p>
      ) : (
        <>
          <div className="stat-grid">
            <StatCard label="Messages per minute" value={String(stats.messagesPerMinute)} hint="messages in the last 60 seconds, all rooms" />
            <StatCard
              label="Largest room"
              value={stats.largestRoom ? `#${stats.largestRoom.room}` : '—'}
              hint={stats.largestRoom ? `${stats.largestRoom.online} user(s) online` : 'no one is in a room'}
            />
            <StatCard
              label="Most active user"
              value={stats.mostActiveUser?.username ?? '—'}
              hint={
                stats.mostActiveUser
                  ? `${stats.mostActiveUser.messages} messages in total` +
                    (stats.mostActiveUserLastMinute
                      ? ` · now: ${stats.mostActiveUserLastMinute.username} (${stats.mostActiveUserLastMinute.messages}/min)`
                      : '')
                  : 'no messages yet'
              }
            />
            <StatCard label="Connected users" value={String(stats.connectedUsers)} hint={`${stats.connections} open connection(s)`} />
          </div>

          <div className="dash-row">
            <div className="card">
              <h3>Messages per minute over time</h3>
              <LineChart points={history.map((p) => p.mpm)} />
              <h3 style={{ marginTop: 16 }}>Connected users over time</h3>
              <LineChart points={history.map((p) => p.users)} color="var(--green)" />
              <p className="muted small">Last {history.length} updates (one at least every 2 s).</p>
            </div>

            <div className="card">
              <h3>Rooms</h3>
              <table className="rooms-table">
                <thead>
                  <tr>
                    <th>Room</th>
                    <th>Online</th>
                    <th>Msgs / min</th>
                    <th>Total msgs</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.rooms.length === 0 && (
                    <tr>
                      <td colSpan={4} className="muted">
                        No rooms yet
                      </td>
                    </tr>
                  )}
                  {stats.rooms.map((r) => (
                    <tr key={r.room} className={stats.largestRoom?.room === r.room ? 'highlight' : ''}>
                      <td>#{r.room}</td>
                      <td>
                        <div className="bar-cell">
                          <div className="bar" style={{ width: `${(r.online / maxRoomOnline) * 100}%` }} />
                          <span>{r.online}</span>
                        </div>
                      </td>
                      <td>{r.messagesLastMinute}</td>
                      <td>{r.totalMessages}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <h3 style={{ marginTop: 16 }}>Top users (all time)</h3>
              <ol className="top-users">
                {stats.topUsers.map((u) => (
                  <li key={u.username}>
                    <span>{u.username}</span>
                    <span className="muted">{u.messages}</span>
                  </li>
                ))}
                {stats.topUsers.length === 0 && <li className="muted">No messages yet</li>}
              </ol>
            </div>
          </div>
        </>
      )}
    </main>
  );
}

function StatCard({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="card stat-card">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      <span className="muted small">{hint}</span>
    </div>
  );
}

function LineChart({ points, color = 'var(--accent)' }: { points: number[]; color?: string }) {
  const w = 520;
  const h = 120;
  if (points.length < 2) return <div className="chart-empty muted small">collecting data…</div>;
  const max = Math.max(1, ...points);
  const step = w / (HISTORY_POINTS - 1);
  const offset = (HISTORY_POINTS - points.length) * step;
  const xy = points.map((v, i) => [offset + i * step, h - 6 - (v / max) * (h - 16)] as const);
  const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${line} L${xy[xy.length - 1][0].toFixed(1)},${h} L${xy[0][0].toFixed(1)},${h} Z`;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="chart" preserveAspectRatio="none" role="img">
      <line x1="0" x2={w} y1={h - 6} y2={h - 6} className="axis" />
      <path d={area} fill={color} opacity={0.12} />
      <path d={line} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" />
      <text x={w - 4} y={14} textAnchor="end" className="chart-label">
        max {max} · now {points[points.length - 1]}
      </text>
    </svg>
  );
}
