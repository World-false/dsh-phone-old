// .dshapp 应用包一键体检脚本：给开发者和 AI 在打包后自检用。
// 用法：node dev/verify-package.mjs <包路径.dshapp>
//
// 检查内容：
//   1. 宿主同款 inspectPackage 校验（zip 格式、路径穿越、manifest 字段、权限配对、图标与体积）
//   2. 源码静态检查（禁止自带 React、提醒禁用 Node 模块、提醒别写死颜色）
//   3. 最小运行冒烟（入口能导出挂载函数、mount 不抛错、必须返回 unmount、unmount 能清干净）
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { inspectPackage } from '../lib/apps.js';

const target = process.argv[2];
if (!target) {
  console.error('用法：node dev/verify-package.mjs <应用包路径.dshapp>');
  process.exit(1);
}

let passed = 0;
const warnings = [];
const failures = [];
const ok = (label, detail) => {
  passed += 1;
  console.log('  ok   ' + label + (detail ? '  (' + detail + ')' : ''));
};
const warn = (label, detail) => {
  warnings.push(label + (detail ? '：' + detail : ''));
  console.log('  WARN ' + label + (detail ? '  → ' + detail : ''));
};
const bad = (label, detail) => {
  failures.push(label + (detail ? '：' + detail : ''));
  console.log('  FAIL ' + label + (detail ? '  → ' + detail : ''));
};

console.log('体检应用包：' + target);

let buffer;
try {
  buffer = await readFile(target);
  ok('读到文件', buffer.length + ' 字节');
} catch (error) {
  bad('读取文件失败', error && error.message ? error.message : String(error));
  process.exit(1);
}

console.log('\n=== 1. 宿主同款拆包与清单校验 ===');
let inspected;
try {
  inspected = inspectPackage(buffer);
  const { manifest, files, entryName, iconName } = inspected;
  ok('zip 与路径安全校验通过', [...files.keys()].join(', '));
  ok('清单校验通过', manifest.id + ' v' + manifest.version + ' / api=' + manifest.api);
  ok('入口与图标存在', entryName + ' / ' + iconName);
  ok('权限声明', manifest.permissions.length > 0 ? manifest.permissions.join(', ') : '(无权限)');
  if (manifest.backend) ok('绑定后端插件', manifest.backend);
} catch (error) {
  bad('拆包或清单校验失败', error && error.message ? error.message : String(error));
  process.exit(1);
}

console.log('\n=== 2. 源码静态检查 ===');
const { manifest, source } = inspected;

if (/__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED|react\.production\.min\.js/.test(source)) {
  bad('检测到把 React 打包进了 main.js', '应用必须用手机提供的 ctx.react / require("react")，不能自带 React');
} else {
  ok('未发现自带 React 副本');
}

const badRequires = [];
for (const match of source.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)) {
  const name = match[1];
  if (name !== 'react' && name !== 'react-dom' && name !== 'react-dom/client') {
    badRequires.push(name);
  }
}
if (badRequires.length > 0) {
  bad('入口引用了手机不允许的模块', [...new Set(badRequires)].join(', '));
} else {
  ok('require 引用符合契约（仅限 react / react-dom）');
}

if (/\/dsh-phone\/api/.test(source)) {
  warn('源码里出现了 /dsh-phone/api', '应用应走 ctx.storage 和 ctx.api.call，不要直接调手机自身接口');
}

const rawHex = (source.match(/#[0-9a-fA-F]{6}\b/g) || []).filter((c) => c.toLowerCase() !== '#ffffff');
if (rawHex.length > 6) {
  warn('源码里出现较多固定十六进制颜色（' + rawHex.length + ' 处）', '建议改用 var(--dsw-alias-*) 跟随深浅主题');
} else {
  ok('主题配色检查通过');
}

console.log('\n=== 3. 挂载与卸载冒烟 ===');
function fakeElement(tag) {
  const node = {
    tagName: String(tag || 'div').toUpperCase(),
    nodeType: 1,
    className: '',
    id: '',
    style: { cssText: '', setProperty() {}, removeProperty() {} },
    dataset: {},
    children: [],
    childNodes: [],
    parentNode: null,
    textContent: '',
    innerHTML: '',
    value: '',
    appendChild(child) {
      if (child && typeof child === 'object') {
        child.parentNode = node;
        node.children.push(child);
        node.childNodes.push(child);
      }
      return child;
    },
    insertBefore(child) {
      return node.appendChild(child);
    },
    removeChild(child) {
      node.children = node.children.filter((one) => one !== child);
      node.childNodes = node.childNodes.filter((one) => one !== child);
      if (child) child.parentNode = null;
      return child;
    },
    replaceChildren(...items) {
      node.children = [];
      node.childNodes = [];
      for (const item of items) node.appendChild(item);
    },
    setAttribute(k, v) { node[k] = v; },
    getAttribute(k) { return node[k] ?? null; },
    removeAttribute(k) { delete node[k]; },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener() {},
    removeEventListener() {},
    remove() { if (node.parentNode) node.parentNode.removeChild(node); },
    focus() {},
    blur() {},
    click() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 264, height: 340, right: 264, bottom: 340 }; },
  };
  return node;
}

const fakeReact = {
  createElement(type, props, ...children) {
    return { type, props: { ...(props || {}), children } };
  },
  Fragment: Symbol.for('react.fragment'),
  useState(init) { return [typeof init === 'function' ? init() : init, () => {}]; },
  useEffect() {},
  useLayoutEffect() {},
  useRef(init) { return { current: init === undefined ? null : init }; },
  useMemo(fn) { return fn(); },
  useCallback(fn) { return fn; },
};

const fakeReactDOM = {
  createRoot(container) {
    const marker = fakeElement('div');
    return {
      render() {
        if (!container.children.includes(marker)) container.appendChild(marker);
      },
      unmount() {
        marker.remove();
      },
    };
  },
};

const timers = new Set();
const fakeDocument = {
  documentElement: { lang: 'zh-CN' },
  head: fakeElement('head'),
  body: fakeElement('body'),
  createElement: fakeElement,
  createElementNS: (_ns, tag) => fakeElement(tag),
  createTextNode: (text) => ({ nodeType: 3, textContent: String(text || ''), parentNode: null, remove() {} }),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
};
const fakeWindow = {
  document: fakeDocument,
  console: { log() {}, warn() {}, error() {} },
  setTimeout(fn, ms) {
    const t = setTimeout(fn, Math.min(Number(ms) || 0, 50));
    timers.add(t);
    return t;
  },
  clearTimeout(t) {
    timers.delete(t);
    clearTimeout(t);
  },
  setInterval() { return 1; },
  clearInterval() {},
  requestAnimationFrame() { return 1; },
  cancelAnimationFrame() {},
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  Audio: function Audio() { this.paused = true; this.pause = () => {}; this.play = async () => {}; },
};

try {
  const sandbox = vm.createContext({
    window: fakeWindow,
    document: fakeDocument,
    console: fakeWindow.console,
    setTimeout: fakeWindow.setTimeout,
    clearTimeout: fakeWindow.clearTimeout,
    setInterval: fakeWindow.setInterval,
    clearInterval: fakeWindow.clearInterval,
    requestAnimationFrame: fakeWindow.requestAnimationFrame,
    cancelAnimationFrame: fakeWindow.cancelAnimationFrame,
    URL,
    Promise,
    JSON,
    Math,
    Date,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Map,
    Set,
    Uint8Array,
  });

  const moduleObject = { exports: {} };
  const scopedRequire = (name) => {
    if (name === 'react') return fakeReact;
    if (name === 'react-dom' || name === 'react-dom/client') return fakeReactDOM;
    throw new Error('不允许 require("' + name + '")');
  };
  const fn = vm.runInContext(
    '(function(module, exports, require, console) {\n' + source + '\n})',
    sandbox,
    { filename: 'dshapp/' + manifest.id + '/main.js' },
  );
  fn(moduleObject, moduleObject.exports, scopedRequire, fakeWindow.console);
  const exported = moduleObject.exports;
  const mountFn =
    typeof exported === 'function'
      ? exported
      : exported && typeof exported.default === 'function'
        ? exported.default
        : exported && typeof exported.mount === 'function'
          ? exported.mount
          : null;

  if (typeof mountFn !== 'function') {
    bad('入口未导出挂载函数', 'module.exports 必须是 function mount(ctx)');
  } else {
    ok('入口成功导出挂载函数');
    const root = fakeElement('div');
    const appCtx = {
      root,
      react: fakeReact,
      reactDOM: fakeReactDOM,
      locale: 'zh',
      theme: 'light',
      permissions: Object.freeze(manifest.permissions.slice()),
      api: {
        async call() {
          if (!manifest.permissions.includes('host')) throw new Error('没有 host 权限');
          return { ok: true, data: {} };
        },
      },
      storage: {
        async get() {
          if (!manifest.permissions.includes('storage')) throw new Error('没有 storage 权限');
          return null;
        },
        async set(v) {
          if (!manifest.permissions.includes('storage')) throw new Error('没有 storage 权限');
          return v;
        },
      },
      onChange() { return () => {}; },
      setPlaying() {},
    };
    const unmount = mountFn(appCtx);
    if (typeof unmount !== 'function') {
      bad('挂载函数没有返回卸载函数', '手机会拒绝打开不返回卸载函数的应用');
    } else {
      ok('挂载成功并返回了卸载函数');
      unmount();
      ok('卸载函数执行无报错');
      if (root.children.length > 0) {
        warn('卸载后 ctx.root 里还剩 ' + root.children.length + ' 个节点', '建议在 unmount() 里清干净 DOM');
      } else {
        ok('卸载后容器已清空');
      }
    }
  }
} catch (error) {
  bad('挂载/卸载冒烟报错', error && error.message ? error.message : String(error));
} finally {
  for (const t of timers) clearTimeout(t);
}

console.log('\n体检结果：通过 ' + passed + ' 项，提醒 ' + warnings.length + ' 项，失败 ' + failures.length + ' 项');
if (failures.length > 0) process.exit(1);
