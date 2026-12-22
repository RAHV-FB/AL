// Vite turns `import X from './x.worker?worker&inline'` into a Worker class whose code sits inside the one HTML
// file, so it also runs from file:// and offline.
declare module '*?worker&inline' {
  const InlineWorker: new (options?: { name?: string }) => Worker;
  export default InlineWorker;
}
