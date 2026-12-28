'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, useEffect, useState } from 'react';
import { DEFAULT_ROOMS, loadSession, saveSession } from '@/lib/config';

export default function JoinPage() {
  const router = useRouter();
  const [username, setUsername] = useState('');
  const [room, setRoom] = useState('general');
  const [adminKey, setAdminKey] = useState('');
  const [showAdmin, setShowAdmin] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const s = loadSession();
    if (s) {
      setUsername(s.username);
      setRoom(s.room);
      if (s.adminKey) {
        setAdminKey(s.adminKey);
        setShowAdmin(true);
      }
    }
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const name = username.trim();
    const r = room.trim().toLowerCase().replace(/\s+/g, '-');
    if (name.length < 2 || name.length > 20) return setError('Username must be 2-20 characters.');
    if (!r) return setError('Choose a room.');
    saveSession({ username: name, room: r, adminKey: adminKey.trim() || undefined });
    router.push('/chat');
  };

  return (
    <main className="center-page">
      <form className="card join-card" onSubmit={submit}>
        <h1>Join the chat</h1>
        <p className="muted">Open this page in another tab or browser window to log in as a second user.</p>

        <label>
          Username
          <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="e.g. reham" maxLength={20} autoFocus />
        </label>

        <label>
          Room
          <input value={room} onChange={(e) => setRoom(e.target.value)} list="rooms" placeholder="general" maxLength={30} />
          <datalist id="rooms">
            {DEFAULT_ROOMS.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
        </label>
        <div className="chips">
          {DEFAULT_ROOMS.map((r) => (
            <button type="button" key={r} className={`chip ${room === r ? 'active' : ''}`} onClick={() => setRoom(r)}>
              #{r}
            </button>
          ))}
        </div>

        <button type="button" className="link-btn" onClick={() => setShowAdmin((v) => !v)}>
          {showAdmin ? 'Hide admin key' : 'I am an admin'}
        </button>
        {showAdmin && (
          <label>
            Admin key <span className="muted">(ADMIN_KEY from the server .env)</span>
            <input type="password" value={adminKey} onChange={(e) => setAdminKey(e.target.value)} placeholder="admin key" />
          </label>
        )}

        {error && <p className="error">{error}</p>}
        <button className="primary" type="submit">
          Enter chat
        </button>
      </form>
    </main>
  );
}
