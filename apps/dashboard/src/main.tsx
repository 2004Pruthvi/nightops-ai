import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import './styles.css';
import { Dashboard } from './index.js';

const root = document.getElementById('root');
if (!root) throw new Error('Dashboard mount element is missing');
createRoot(root).render(<StrictMode><Dashboard /></StrictMode>);
