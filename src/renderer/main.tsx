import React from 'react';
import ReactDOM from 'react-dom/client';
import type { SlideFlowBridge } from '../main/preload';
import './styles/tokens.css';
import { App } from './App';
import { AudienceView } from './components/AudienceView';

declare global {
  interface Window {
    slideflow: SlideFlowBridge;
  }
}

const isAudienceWindow = typeof window !== 'undefined' && window.location.hash.includes('audience');

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isAudienceWindow ? <AudienceView /> : <App />}
  </React.StrictMode>
);
