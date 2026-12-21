import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { GuideBookView } from '../src/guide/GuideBookView';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <GuideBookView standalone />
    </StrictMode>,
  );
}
