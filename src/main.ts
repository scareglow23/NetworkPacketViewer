import './snapshot';
import './style.css';
import { App } from './ui/app';
import { getLang } from './i18n';

document.documentElement.lang = getLang();

const root = document.getElementById('app');
if (root) new App(root);
