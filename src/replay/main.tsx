import { createRoot } from 'react-dom/client';
import ReplayApp from './ReplayApp';
import { installReplayMeterHook } from './replayMeter';

// 暴露回放资料账 / 出画等待快照，供 800×640 Chromium 验收脚本核对。
installReplayMeterHook();

const container = document.getElementById('root');
if (!container) throw new Error('找不到 #root 挂载点');

createRoot(container).render(<ReplayApp />);
