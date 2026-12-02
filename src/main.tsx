import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {ErrorBoundary} from './components/ErrorBoundary.tsx';
import {TimeModuleProvider} from './context/TimeModuleContext.tsx';
import {initGlobalErrorCapture} from './lib/errorReporter.ts';
import './index.css';

initGlobalErrorCapture();

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <TimeModuleProvider>
      <App />
    </TimeModuleProvider>
  </ErrorBoundary>
);

