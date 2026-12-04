import { useEffect, useState } from 'react';
import { api, setApiUser } from './api';
import { useLoad } from './hooks';
import type { User } from './types';
import { AdminPage } from './pages/Admin';
import { HoldsPage } from './pages/Holds';
import { SendPage } from './pages/Send';
import { WalletPage } from './pages/Wallet';
import { WithdrawPage } from './pages/Withdraw';

const TABS = ['Wallet', 'Send', 'Holds', 'Withdraw', 'Admin'] as const;
type Tab = (typeof TABS)[number];

export function App() {
  const [userId, setUserId] = useState<string | null>(() => localStorage.getItem('wallet.userId'));
  const [tab, setTab] = useState<Tab>('Wallet');
  const [version, setVersion] = useState(0);
  const users = useLoad(() => api<{ data: User[] }>('GET', '/v1/users').then((r) => r.data), []);

  setApiUser(userId);
  const me = users.data?.find((u) => u.id === userId) ?? null;

  useEffect(() => {
    // Forget a saved user that no longer exists (for example after a database reset).
    if (users.data && userId && !users.data.some((u) => u.id === userId)) {
      localStorage.removeItem('wallet.userId');
      setUserId(null);
    }
  }, [users.data, userId]);

  const login = (id: string | null) => {
    if (id) localStorage.setItem('wallet.userId', id);
    else localStorage.removeItem('wallet.userId');
    setUserId(id);
    setTab('Wallet');
  };
  const changed = () => setVersion((v) => v + 1);

  if (users.error) {
    return (
      <main className="center">
        <h1>wallet-service</h1>
        <p className="notice error">Cannot reach the API: {users.error}</p>
      </main>
    );
  }

  if (!me) {
    return (
      <main className="center">
        <h1>wallet-service</h1>
        <p className="muted">Pick a demo user. There is no real login in this demo.</p>
        <ul className="user-list">
          {(users.data ?? []).map((u) => (
            <li key={u.id}>
              <button className="user-pick" onClick={() => login(u.id)}>
                <span className="avatar" aria-hidden>{u.name[0]}</span>
                <span>
                  <strong>{u.name}</strong>
                  <span className="muted"> @{u.handle}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <p className="muted small">
          API reference at <a href="/docs">/docs</a>
        </p>
      </main>
    );
  }

  return (
    <>
      <header className="top">
        <div className="brand">wallet-service</div>
        <nav aria-label="Sections">
          {TABS.map((t) => (
            <button key={t} className={t === tab ? 'tab active' : 'tab'} onClick={() => setTab(t)} aria-current={t === tab ? 'page' : undefined}>
              {t}
            </button>
          ))}
        </nav>
        <div className="who">
          <label htmlFor="switch-user" className="sr-only">Signed in as</label>
          <select id="switch-user" value={me.id} onChange={(e) => login(e.target.value)}>
            {(users.data ?? []).map((u) => (
              <option key={u.id} value={u.id}>{u.name}</option>
            ))}
          </select>
          <button className="link" onClick={() => login(null)}>Sign out</button>
        </div>
      </header>
      <main className="page" key={`${me.id}:${tab}`}>
        {tab === 'Wallet' && <WalletPage version={version} onChange={changed} />}
        {tab === 'Send' && <SendPage me={me} users={users.data ?? []} version={version} onChange={changed} />}
        {tab === 'Holds' && <HoldsPage version={version} onChange={changed} />}
        {tab === 'Withdraw' && <WithdrawPage version={version} onChange={changed} />}
        {tab === 'Admin' && <AdminPage version={version} onChange={changed} />}
      </main>
      <footer className="foot muted small">
        Demo build. Amounts are simulated. <a href="/docs">API docs</a>
      </footer>
    </>
  );
}
