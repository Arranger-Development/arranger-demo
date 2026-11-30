import process from 'node:process';

delete process.env.DASHSCOPE_API_KEY;
delete process.env.RINGO_DEMO_ACCESS_CODE;
const { build } = await import('vite');
await build({ mode: 'demo' });
