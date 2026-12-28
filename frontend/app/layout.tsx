import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';

export const metadata: Metadata = {
  title: 'CS425 Live Chat',
  description: 'Multi-room live chat (WebSocket) with a live statistics dashboard (SSE)',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <Link href="/" className="brand">
            CS425 Live Chat
          </Link>
          <nav>
            <Link href="/">Join</Link>
            <Link href="/chat">Chat</Link>
            <Link href="/admin">Admin dashboard</Link>
          </nav>
        </header>
        {children}
      </body>
    </html>
  );
}
