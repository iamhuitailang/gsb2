import './styles.css';
import { App } from './app';
import { stageScene } from './presets';

const app = new App(stageScene());

// 侧栏面板通过事件请求重渲染，避免 UI 层反向依赖 App 实例
window.addEventListener('scene-changed', () => app.renderAll());
window.addEventListener('select-piece', (e) => {
  const id = (e as CustomEvent<string>).detail;
  app.selectById(id);
});

// 暴露给控制台手工调试
declare global {
  interface Window {
    shadowApp: App;
  }
}
window.shadowApp = app;
