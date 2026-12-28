'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { ChatSession, clearSession, DEFAULT_ROOMS, loadSession, saveSession, SERVER_URL } from '@/lib/config';
import { Ack, ChatMessage, JoinAck, PresencePayload, RoomMember } from '@/lib/types';

type Item = ({ kind: 'msg' } & ChatMessage) | { kind: 'notice'; id: string; text: string; at: string };
type Status = 'connecting' | 'connected' | 'disconnected';

const TYPING_IDLE_MS = 2000;

export default function ChatPage() {
  const router = useRouter();
  const [session, setSession] = useState<ChatSession | null>(null);

  const [status, setStatus] = useState<Status>('connecting');
  const [manualOffline, setManualOffline] = useState(false);
  const [room, setRoom] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [muted, setMuted] = useState(false);
  const [kicked, setKicked] = useState<string | null>(null);

  const [items, setItems] = useState<Item[]>([]);
  const [members, setMembers] = useState<RoomMember[]>([]);
  const [banned, setBanned] = useState<string[]>([]);
  const [presence, setPresence] = useState<PresencePayload>({ users: [], rooms: [], onlineCount: 0 });
  const [typingUsers, setTypingUsers] = useState<string[]>([]);

  const [text, setText] = useState('');
  const [newRoom, setNewRoom] = useState('');
  const [toast, setToast] = useState<{ text: string; tone: 'info' | 'warn' | 'error' } | null>(null);

  const socketRef = useRef<Socket | null>(null);
  const roomRef = useRef('');
  /** Id of the newest message this client has: sent to the server on reconnect (state recovery). */
  const lastIdRef = useRef<string | null>(null);
  const seenIds = useRef<Set<string>>(new Set());
  const typingSent = useRef(false);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const showToast = useCallback((t: string, tone: 'info' | 'warn' | 'error' = 'info') => {
    setToast({ text: t, tone });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3500);
  }, []);

  /** Adds messages, skipping any we already have, and remembers the newest id. */
  const addMessages = useCallback((msgs: ChatMessage[], replace = false) => {
    if (replace) seenIds.current = new Set();
    const fresh = msgs.filter((m) => !seenIds.current.has(m.id));
    fresh.forEach((m) => {
      seenIds.current.add(m.id);
      // ObjectIds are fixed-length hex, so string comparison = creation order.
      if (!lastIdRef.current || m.id > lastIdRef.current) lastIdRef.current = m.id;
    });
    setItems((prev) => {
      const base = replace ? [] : prev;
      return [...base, ...fresh.map((m) => ({ kind: 'msg' as const, ...m }))];
    });
    return fresh.length;
  }, []);

  const addNotice = useCallback((t: string, at = new Date().toISOString()) => {
    setItems((prev) => [...prev, { kind: 'notice', id: `n-${at}-${Math.random()}`, text: t, at }]);
  }, []);

  /** Joins roomRef.current, sending lastMessageId so the server can return what we missed. */
  const join = useCallback(() => {
    const s = socketRef.current;
    const sess = loadSession();
    if (!s || !sess) return;
    s.emit(
      'joinRoom',
      { username: sess.username, room: roomRef.current, adminKey: sess.adminKey, lastMessageId: lastIdRef.current },
      (ack: Ack<JoinAck>) => {
        if (!ack.ok) {
          if (ack.error === 'banned') setKicked(ack.message);
          else showToast(ack.message, 'error');
          if (ack.error === 'invalid_admin_key' || ack.error === 'invalid_username') {
            setTimeout(() => router.push('/'), 1500);
          }
          return;
        }
        setKicked(null);
        setIsAdmin(ack.isAdmin);
        setMuted(ack.muted);
        setMembers(ack.users);
        setBanned(ack.banned ?? []);
        if (ack.mode === 'recovery') {
          const n = addMessages(ack.messages);
          addNotice(n > 0 ? `Reconnected - recovered ${n} missed message${n === 1 ? '' : 's'}` : 'Reconnected - nothing was missed');
        } else {
          addMessages(ack.messages, true);
        }
      },
    );
  }, [addMessages, addNotice, router, showToast]);

  // ---------- load session ----------
  useEffect(() => {
    const s = loadSession();
    if (!s) {
      router.replace('/');
      return;
    }
    setSession(s);
    setRoom(s.room);
    roomRef.current = s.room;
  }, [router]);

  // ---------- socket lifecycle ----------
  useEffect(() => {
    if (!session) return;
    const socket = io(SERVER_URL, { transports: ['websocket'], reconnectionDelay: 1000 });
    socketRef.current = socket;

    socket.on('connect', () => {
      setStatus('connected');
      join(); // first join, or automatic re-join + recovery after any reconnect
    });
    socket.on('disconnect', () => {
      setStatus('disconnected');
      setTypingUsers([]);
    });
    socket.io.on('reconnect_attempt', () => setStatus('connecting'));

    socket.on('message', (m: ChatMessage) => {
      if (m.room === roomRef.current) addMessages([m]);
    });
    socket.on('notice', (n: { room: string; text: string; at: string }) => {
      if (n.room === roomRef.current) addNotice(n.text, n.at);
    });
    socket.on('typing', (t: { room: string; username: string; isTyping: boolean }) => {
      if (t.room !== roomRef.current) return;
      setTypingUsers((prev) => {
        const rest = prev.filter((u) => u !== t.username);
        return t.isTyping ? [...rest, t.username] : rest;
      });
    });
    socket.on('roomUsers', (p: { room: string; users: RoomMember[]; banned?: string[] }) => {
      if (p.room !== roomRef.current) return;
      setMembers(p.users);
      if (p.banned) setBanned(p.banned);
    });
    socket.on('presence', (p: PresencePayload) => setPresence(p));
    socket.on('rateLimited', (p: { message: string }) => showToast(p.message, 'warn'));
    socket.on('muteStatus', (p: { room: string; muted: boolean; by: string }) => {
      if (p.room !== roomRef.current) return;
      setMuted(p.muted);
      showToast(p.muted ? `You were muted by ${p.by}` : `You were unmuted by ${p.by}`, p.muted ? 'warn' : 'info');
    });
    socket.on('kicked', (p: { room: string; message: string }) => {
      if (p.room !== roomRef.current) return;
      setKicked(p.message);
      setMembers([]);
      setTypingUsers([]);
    });

    return () => {
      socket.removeAllListeners();
      socket.io.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
    };
  }, [session, join, addMessages, addNotice, showToast]);

  // auto-scroll
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items, typingUsers]);

  // ---------- actions ----------
  const stopTyping = () => {
    if (typingTimer.current) clearTimeout(typingTimer.current);
    if (typingSent.current) {
      socketRef.current?.emit('typing', { isTyping: false });
      typingSent.current = false;
    }
  };

  const onType = (value: string) => {
    setText(value);
    if (!value.trim()) return stopTyping();
    if (!typingSent.current) {
      socketRef.current?.emit('typing', { isTyping: true });
      typingSent.current = true;
    }
    if (typingTimer.current) clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(stopTyping, TYPING_IDLE_MS);
  };

  const send = (e: FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (!value || !socketRef.current?.connected) return;
    stopTyping();
    socketRef.current.emit('sendMessage', { text: value }, (ack: Ack<{ message: ChatMessage }>) => {
      if (ack.ok) {
        setText('');
        addMessages([ack.message]);
      } else if (ack.error !== 'rate_limited') {
        showToast(ack.message, 'error'); // rate limit already shown by the 'rateLimited' event
      }
    });
  };

  /** Sends 5 messages at once to show the rate limiter (only 2 per second are accepted). */
  const burstTest = () => {
    const s = socketRef.current;
    if (!s?.connected) return;
    let accepted = 0;
    let rejected = 0;
    for (let i = 1; i <= 5; i++) {
      s.emit('sendMessage', { text: `Burst test message ${i}/5` }, (ack: Ack) => {
        if (ack.ok) accepted++;
        else rejected++;
        if (accepted + rejected === 5) showToast(`Burst test: ${accepted} accepted, ${rejected} rejected by the rate limiter`, 'warn');
      });
    }
  };

  const toggleConnection = () => {
    const s = socketRef.current;
    if (!s) return;
    if (s.connected) {
      setManualOffline(true);
      s.disconnect();
    } else {
      setManualOffline(false);
      s.connect(); // 'connect' handler re-joins with lastMessageId -> recovery
    }
  };

  const switchRoom = (target: string) => {
    const r = target.trim().toLowerCase().replace(/\s+/g, '-');
    if (!r || (r === roomRef.current && !kicked)) return;
    stopTyping();
    roomRef.current = r;
    lastIdRef.current = null;
    seenIds.current = new Set();
    setRoom(r);
    setItems([]);
    setMembers([]);
    setTypingUsers([]);
    setKicked(null);
    setNewRoom('');
    const sess = loadSession();
    if (sess) saveSession({ ...sess, room: r });
    join();
  };

  const adminAction = (event: 'admin:kick' | 'admin:mute' | 'admin:unban', payload: object) => {
    socketRef.current?.emit(event, payload, (ack: Ack<{ banned?: string[] }>) => {
      if (!ack.ok) return showToast(ack.message, 'error');
      if (ack.banned) setBanned(ack.banned);
    });
  };

  const logout = () => {
    socketRef.current?.disconnect();
    clearSession();
    router.push('/');
  };

  if (!session) return null;

  const roomsList = Array.from(new Set([...DEFAULT_ROOMS, ...presence.rooms.map((r) => r.room), room]));
  const onlineIn = (r: string) => presence.rooms.find((x) => x.room === r)?.online ?? 0;
  const othersTyping = typingUsers.filter((u) => u !== session.username);

  return (
    <main className="chat-layout">
      {/* ---------- left: rooms + presence ---------- */}
      <aside className="panel">
        <section>
          <h3>Rooms</h3>
          <ul className="room-list">
            {roomsList.map((r) => (
              <li key={r}>
                <button className={r === room ? 'active' : ''} onClick={() => switchRoom(r)}>
                  <span>#{r}</span>
                  <span className="badge">{onlineIn(r)}</span>
                </button>
              </li>
            ))}
          </ul>
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              switchRoom(newRoom);
            }}
          >
            <input value={newRoom} onChange={(e) => setNewRoom(e.target.value)} placeholder="new room…" maxLength={30} />
            <button type="submit">Go</button>
          </form>
        </section>

        <section>
          <h3>
            Presence <span className="muted">({presence.onlineCount} online)</span>
          </h3>
          <ul className="presence-list">
            {presence.users.map((u) => (
              <li key={u.username} title={`last change ${new Date(u.lastSeen).toLocaleTimeString()}`}>
                <span className={`dot ${u.status}`} />
                <span className="name">
                  {u.username}
                  {u.username === session.username && ' (you)'}
                </span>
                <span className="muted small">{u.status === 'online' ? `#${u.room}` : 'offline'}</span>
              </li>
            ))}
          </ul>
        </section>
      </aside>

      {/* ---------- center: messages ---------- */}
      <section className="chat-main">
        <div className="chat-header">
          <div>
            <h2>#{room}</h2>
            <span className="muted small">
              signed in as <b>{session.username}</b>
              {isAdmin && <span className="tag admin">admin</span>}
              {muted && <span className="tag muted-tag">muted</span>}
            </span>
          </div>
          <div className="header-actions">
            <span className={`status ${status}`}>{manualOffline ? 'offline (manual)' : status}</span>
            <button onClick={toggleConnection} title="Disconnect and reconnect to test state recovery">
              {status === 'connected' ? 'Disconnect' : 'Reconnect'}
            </button>
            <button onClick={burstTest} disabled={status !== 'connected' || muted} title="Send 5 messages at once to test rate limiting">
              Burst test
            </button>
            <button onClick={logout}>Leave</button>
          </div>
        </div>

        <div className="messages" ref={listRef}>
          {items.length === 0 && <p className="muted center">No messages yet. Say hi!</p>}
          {items.map((it) =>
            it.kind === 'notice' || it.type === 'system' ? (
              <div key={it.id} className="notice">
                {it.text}
              </div>
            ) : (
              <div key={it.id} className={`bubble ${it.username === session.username ? 'mine' : ''}`}>
                <div className="meta">
                  <b>{it.username}</b>
                  <span>{new Date(it.createdAt).toLocaleTimeString()}</span>
                </div>
                <div className="text">{it.text}</div>
              </div>
            ),
          )}
        </div>

        <div className="typing-line">
          {othersTyping.length > 0 &&
            `${othersTyping.join(', ')} ${othersTyping.length === 1 ? 'is' : 'are'} typing…`}
        </div>

        {kicked ? (
          <div className="kicked-box">
            <p>{kicked}</p>
            <p className="muted">Pick another room on the left to keep chatting.</p>
          </div>
        ) : (
          <form className="composer" onSubmit={send}>
            <input
              value={text}
              onChange={(e) => onType(e.target.value)}
              placeholder={muted ? 'You are muted by an admin' : status === 'connected' ? `Message #${room}` : 'Disconnected…'}
              disabled={muted || status !== 'connected'}
              maxLength={1000}
            />
            <button className="primary" type="submit" disabled={muted || status !== 'connected' || !text.trim()}>
              Send
            </button>
          </form>
        )}
      </section>

      {/* ---------- right: room members + admin tools ---------- */}
      <aside className="panel">
        <section>
          <h3>In #{room}</h3>
          <ul className="member-list">
            {members.map((m) => (
              <li key={m.username}>
                <div>
                  <span className="dot online" />
                  {m.username}
                  {m.isAdmin && <span className="tag admin">admin</span>}
                  {m.muted && <span className="tag muted-tag">muted</span>}
                </div>
                {isAdmin && !m.isAdmin && m.username !== session.username && (
                  <div className="admin-actions">
                    <button onClick={() => adminAction('admin:mute', { username: m.username, muted: !m.muted })}>
                      {m.muted ? 'Unmute' : 'Mute'}
                    </button>
                    <button className="danger" onClick={() => adminAction('admin:kick', { username: m.username })}>
                      Kick
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>

        {isAdmin && (
          <section>
            <h3>Banned from #{room}</h3>
            {banned.length === 0 ? (
              <p className="muted small">Nobody. Kicked users appear here and cannot rejoin.</p>
            ) : (
              <ul className="member-list">
                {banned.map((u) => (
                  <li key={u}>
                    <div>{u}</div>
                    <div className="admin-actions">
                      <button onClick={() => adminAction('admin:unban', { username: u })}>Unban</button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </aside>

      {toast && <div className={`toast ${toast.tone}`}>{toast.text}</div>}
    </main>
  );
}
