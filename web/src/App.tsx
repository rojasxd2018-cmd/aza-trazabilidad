import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { ROLNAME, type Rol, type Usuario, login as apiLogin, logout as apiLogout, refrescar, setSessionLostHandler } from './api';
import Cambio from './pages/CambioClave';
import FlujoProceso from './pages/FlujoProceso';
import Dashboard from './pages/Dashboard';
import Ajustes from './pages/Ajustes';
import Alertas from './pages/Alertas';
import Historico from './pages/Historico';
import Login from './pages/Login';
import Lotes from './pages/Lotes';
import MisTrabajos from './pages/MisTrabajos';
import Ranking from './pages/Ranking';
import Recetas from './pages/Recetas';
import Recientes from './pages/Recientes';
import Simulador from './pages/Simulador';
import UsuariosPage from './pages/Usuarios';

interface Ctx { user: Usuario | null; login: (c: string, k: string) => Promise<void>; logout: () => Promise<void>; setUser: (u: Usuario | null) => void }
const AuthCtx = createContext<Ctx>(null as unknown as Ctx);
export const useAuth = () => useContext(AuthCtx);

function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Usuario | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setSessionLostHandler(() => setUser(null));
    refrescar().then((u) => { setUser(u); setReady(true); });
  }, []);
  const login = useCallback(async (c: string, k: string) => setUser(await apiLogin(c, k)), []);
  const logout = useCallback(async () => { await apiLogout(); setUser(null); }, []);
  if (!ready) return <p className="hint" style={{ padding: 24 }}>Cargando…</p>;
  return <AuthCtx.Provider value={{ user, login, logout, setUser }}>{children}</AuthCtx.Provider>;
}

const NAV: Record<Rol, [string, string][]> = {
  OPERADOR: [['/recientes', 'Resultados recientes'], ['/flujo', 'Flujo en vivo'], ['/mis-trabajos', 'Mis trabajos']],
  SUPERVISOR: [['/dashboard', 'Dashboard'], ['/flujo', 'Flujo en vivo'], ['/alertas', 'Alertas'], ['/ranking', 'Ranking de operadores'], ['/historico', 'Histórico'], ['/recetas', 'Recetas'], ['/lotes', 'Lotes y batches']],
  ADMINISTRADOR: [['/dashboard', 'Dashboard'], ['/flujo', 'Flujo en vivo'], ['/alertas', 'Alertas'], ['/ranking', 'Ranking de operadores'], ['/historico', 'Histórico'], ['/recetas', 'Recetas'], ['/lotes', 'Lotes y batches'], ['/usuarios', 'Usuarios y roles'], ['/ajustes', 'Parámetros de seguridad']],
};
export const inicioDe = (r: Rol) => (r === 'OPERADOR' ? '/recientes' : '/dashboard');

function Tema() {
  const [t, setT] = useState<string>(() => { try { return localStorage.getItem('aza-tema') ?? 'auto'; } catch { return 'auto'; } });
  useEffect(() => {
    if (t === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem('aza-tema', t); } catch { /* sin almacenamiento */ }
  }, [t]);
  const sig = t === 'auto' ? 'dark' : t === 'dark' ? 'light' : 'auto';
  return <button className="btn small" onClick={() => setT(sig)} aria-label="Cambiar tema">Tema: {t === 'auto' ? 'sistema' : t === 'dark' ? 'oscuro' : 'claro'}</button>;
}

function Layout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const nav = useNavigate();
  return (
    <div className="wrap">
      <header className="topbar">
        <div className="brand"><b>AZA · Trazabilidad</b><span>Inspección de trefilado</span></div>
        <div className="who">
          {user && <><span className="chip">{user.nombre}</span><span className="chip">{ROLNAME[user.rol]}</span></>}
          <Tema />
          {user && <button className="btn small" onClick={async () => { await logout(); nav('/login'); }}>Salir</button>}
        </div>
      </header>
      {user ? (
        <div className="shell">
          <nav className="nav" aria-label="Principal">
            {NAV[user.rol].map(([to, label]) => <NavLink key={to} to={to}>{label}</NavLink>)}
          </nav>
          <main>{children}</main>
        </div>
      ) : <main style={{ paddingBlock: 20 }}>{children}</main>}
    </div>
  );
}

function Privada({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const loc = useLocation();
  if (!user) return <Navigate to="/login" state={{ from: loc.pathname }} replace />;
  if (user.debe_cambiar_clave) return <Cambio />;
  return <>{children}</>;
}

export default function App() {
  return (
    <AuthProvider>
      <Layout>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/simulador" element={<Simulador />} />
          <Route path="/recientes" element={<Privada><Recientes /></Privada>} />
          <Route path="/flujo" element={<Privada><FlujoProceso /></Privada>} />
          <Route path="/mis-trabajos" element={<Privada><MisTrabajos /></Privada>} />
          <Route path="/dashboard" element={<Privada><Dashboard /></Privada>} />
          <Route path="/alertas" element={<Privada><Alertas /></Privada>} />
          <Route path="/ranking" element={<Privada><Ranking /></Privada>} />
          <Route path="/historico" element={<Privada><Historico /></Privada>} />
          <Route path="/recetas" element={<Privada><Recetas /></Privada>} />
          <Route path="/lotes" element={<Privada><Lotes /></Privada>} />
          <Route path="/usuarios" element={<Privada><UsuariosPage /></Privada>} />
          <Route path="/ajustes" element={<Privada><Ajustes /></Privada>} />
          <Route path="*" element={<Inicio />} />
        </Routes>
      </Layout>
    </AuthProvider>
  );
}

function Inicio() {
  const { user } = useAuth();
  return <Navigate to={user ? inicioDe(user.rol) : '/login'} replace />;
}
