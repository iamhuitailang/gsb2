import { createApp } from './ui/app';
import './ui/styles.css';

const root = document.getElementById('app');
if (!root) throw new Error('缺少 #app 挂载点');
createApp(root);
