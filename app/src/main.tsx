import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import '@fontsource-variable/archivo/wdth.css';
import './style.css';
import { api, hasToken, setToken, type User } from './api';
import { Admin } from './Admin';
import { AuctionRoom } from './AuctionRoom';
import { Account, Browse, SignIn } from './Pages';
import { Sell } from './Sell';

export type Config = { ai: string; payments: string; devTools: boolean; requireCard: boolean; categories: string[]; conditions: string[]; defaultSeconds: number; snipeWindowSeconds: number; snipeCapSeconds: number };
type Session = { user: User | null; config: Config; refresh: () => Promise<void>; signIn: (token: string, user: User) => void; signOut: () => void };
const Ctx = createContext<Session>(null!);
export const useSession = () => useContext(Ctx);

function App() {
  const [user, setUser] = useState<User | null>(null), [config, setConfig] = useState<Config | null>(null), [ready, setReady] = useState(false), [error, setError] = useState('');
  const refresh = async () => {
    if (hasToken()) try { setUser(await api('GET', '/me')); } catch (e: any) { if (e.status === 401) { setToken(null); setUser(null); } }
  };
  useEffect(() => { api('GET', '/config').then(setConfig).then(refresh).then(() => setReady(true)).catch((e) => setError(e.message)); }, []);
  if (error) return <main className="page"><h1>The auction house is not answering</h1><p>{error}</p><button onClick={() => location.reload()}>Try again</button></main>;
  if (!ready || !config) return <main className="page"><p>Opening the doors…</p></main>;
  const need = (roles: string[], el: ReactNode) => (user && roles.includes(user.role) ? el : <Navigate to="/sign-in" />);
  return (
    <Ctx value={{ user, config, refresh, signIn: (t, u) => { setToken(t); setUser(u); }, signOut: () => { setToken(null); setUser(null); } }}>
      <header className="bar">
        <Link to="/" className="brand"><i aria-hidden />Paddle</Link>
        <nav>
          <NavLink to="/">Auctions</NavLink>
          {user?.role === 'seller' && <NavLink to="/sell">Sell</NavLink>}
          {user?.role === 'admin' && <NavLink to="/admin">Admin</NavLink>}
          {user ? <NavLink to="/account">{user.name}</NavLink> : <NavLink to="/sign-in">Sign in</NavLink>}
        </nav>
      </header>
      {user?.status === 'suspended' && <p className="note bad banner">This account is suspended. You can look around, but not bid or sell.</p>}
      <Routes>
        <Route path="/" element={<Browse />} />
        <Route path="/auction/:id" element={<AuctionRoom />} />
        <Route path="/sign-in" element={<SignIn />} />
        <Route path="/account" element={need(['bidder', 'seller', 'admin'], <Account />)} />
        <Route path="/sell" element={need(['seller'], <Sell />)} />
        <Route path="/admin" element={need(['admin'], <Admin />)} />
        <Route path="*" element={<main className="page"><h1>There is no page here</h1><Link to="/">See the auctions</Link></main>} />
      </Routes>
    </Ctx>
  );
}
createRoot(document.getElementById('root')!).render(<BrowserRouter><App /></BrowserRouter>);
