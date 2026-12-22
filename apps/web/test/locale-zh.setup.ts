// Unit tests assert the Chinese copy unless a file installs another browser before importing interface modules.
Object.defineProperty(globalThis, 'navigator', { value: { languages: ['zh-CN'], language: 'zh-CN' }, configurable: true });
