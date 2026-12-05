import { useEffect, useState } from 'react';
import { api, setApiUser } from './api';
import { useLoad } from './hooks';
import { withTransition } from './motion';
import type { User } from './types';
import { AdminPage } from './pages/Admin';
import { HoldsPage } from './pages/Holds';
import { SendPage } from './pages/Send';
import { WalletPage } from './pages/Wallet';
import { WithdrawPage } from './pages/Withdraw';
import { Button, Icon, LoadError, Logo, Pills, Skeleton, Toaster } from './ui';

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
    withTransition(() => {
      setUserId(id);
      setTab('Wallet');
    });
  };
  const changed = () => setVersion((v) => v + 1);

  if (users.error) {
    return (
      <main className="center">
        <div className="center-head">
          <span className="logo-lg"><Logo size={30} /></span>
          <h1>wallet-service</h1>
          <p>Cannot reach the API.</p>
        </div>
        <LoadError error={users.error} onRetry={users.reload} />
      </main>
    );
  }

  if (!me) {
    return (
      <main className="center">
        <div className="center-head">
          <span className="logo-lg"><Logo size={30} /></span>
          <h1>wallet-service</h1>
          <p>Pick a demo user. There is no real login in this demo.</p>
        </div>
        {users.loading ? (
          <ul className="user-list" aria-busy="true" aria-label="Loading users">
            {[0, 1, 2, 3].map((i) => (
              <li key={i} className="user-pick" style={{ pointerEvents: 'none' }}>
                <Skeleton width={40} height={40} />
                <span style={{ flex: 1, display: 'grid', gap: 8 }}>
                  <Skeleton width="45%" />
                  <Skeleton width="25%" height={10} />
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <ul className="user-list stagger">
            {(users.data ?? []).map((u, i) => (
              <li key={u.id}>
                <button className="user-pick" onClick={() => login(u.id)}>
                  <span className={`avatar a${i % 4}`} aria-hidden>{u.name[0]}</span>
                  <span className="user-name">
                    <strong>{u.name}</strong>
                    <span className="muted small">@{u.handle}</span>
                  </span>
                  <span className="chev" aria-hidden><Icon name="chevronRight" /></span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="muted small center-foot">
          API reference at <a href="/docs">/docs</a>
        </p>
      </main>
    );
  }

  return (
    <>
      <header className="top">
        <div className="top-inner">
          <div className="brand"><Logo />wallet-service</div>
          <nav aria-label="Sections">
            <Pills mode="nav" items={TABS} value={tab} onChange={(t) => withTransition(() => setTab(t))} />
          </nav>
          <div className="who">
            <label htmlFor="switch-user" className="sr-only">Signed in as</label>
            <select id="switch-user" value={me.id} onChange={(e) => login(e.target.value)}>
              {(users.data ?? []).map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
            <Button variant="ghost" onClick={() => login(null)}>Sign out</Button>
          </div>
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
      <Toaster />
    </>
  );
}
