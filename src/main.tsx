import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {LoginPage} from './pages/LoginPage.tsx';
import {AdminLoginPage} from './pages/AdminLoginPage.tsx';
import {AdminPage} from './pages/AdminPage.tsx';
import {ROUTES, usePathname} from './lib/router.ts';
import './index.css';

function Root() {
  const pathname = usePathname();
  switch (pathname) {
    case ROUTES.login:
      return <LoginPage />;
    case ROUTES.adminLogin:
      return <AdminLoginPage />;
    case ROUTES.admin:
      return <AdminPage />;
    default:
      return <App />;
  }
}

createRoot(document.getElementById('root')!).render(<Root />);
