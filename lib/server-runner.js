// 应用内置后端运行器：让 .dshapp 可以自带 server.js，拖进手机就能跑，不用再单独装 DSH 后端插件。
//
// 生命周期：
//   - 首次收到 app.call（或 /dsh-phone/app/<id>/...）时按需加载
//   - 覆盖安装、卸载应用、或 dsh-phone 插件关闭时自动调用 dispose() 并清缓存
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { APPS_DIR, AppError, assertPermission, readManifest } from './apps.js';
import { safeEntryPath } from './zip.js';

export function serverDataDir(appId) {
  return path.join(APPS_DIR, appId + '.data');
}

export function createServerRunner() {
  const instances = new Map();

  async function ensureLoaded(appId) {
    if (instances.has(appId)) return instances.get(appId);

    const manifest = await readManifest(appId);
    assertPermission(manifest, 'host');
    const serverEntry = typeof manifest.server === 'string' ? manifest.server.trim() : '';
    if (serverEntry === '') throw new AppError('这个应用没有内置后端（server.js）');

    const safeRel = safeEntryPath(serverEntry);
    const appDir = path.join(APPS_DIR, appId);
    const fullPath = path.join(appDir, safeRel);
    const source = await readFile(fullPath, 'utf8').catch(() => null);
    if (source === null) throw new AppError('找不到应用的内置后端文件：' + safeRel);

    const dataDir = serverDataDir(appId);
    await mkdir(dataDir, { recursive: true });

    const moduleObject = { exports: {} };
    const scopedRequire = createRequire(fullPath);
    let factory;
    try {
      factory = new Function(
        'module',
        'exports',
        'require',
        '__filename',
        '__dirname',
        source + '\n//# sourceURL=dshapp-server/' + appId + '/' + safeRel,
      );
      factory(moduleObject, moduleObject.exports, scopedRequire, fullPath, path.dirname(fullPath));
    } catch (error) {
      throw new AppError('应用内置后端加载失败：' + (error && error.message ? error.message : String(error)));
    }

    const exported = moduleObject.exports;
    const createFn =
      typeof exported === 'function'
        ? exported
        : exported && typeof exported.default === 'function'
          ? exported.default
          : exported && typeof exported.createServer === 'function'
            ? exported.createServer
            : null;
    if (typeof createFn !== 'function') {
      throw new AppError('应用内置后端必须通过 module.exports 导出一个初始化函数');
    }

    const instance = await createFn({
      id: appId,
      dataDir,
      fetch: globalThis.fetch.bind(globalThis),
    });
    if (!instance || typeof instance.handle !== 'function') {
      throw new AppError('应用内置后端初始化后必须返回带 handle(method, params) 的对象');
    }

    const entry = {
      handle: instance.handle.bind(instance),
      http: typeof instance.http === 'function' ? instance.http.bind(instance) : null,
      dispose: typeof instance.dispose === 'function' ? instance.dispose.bind(instance) : null,
    };
    instances.set(appId, entry);
    return entry;
  }

  async function call(appId, method, params) {
    const name = typeof method === 'string' ? method.trim() : '';
    if (name === '') throw new AppError('调用后端时没给方法名');
    const entry = await ensureLoaded(appId);
    return await entry.handle(name, params === undefined ? {} : params);
  }

  async function handleHttp(appId, request, response, subpath) {
    const entry = await ensureLoaded(appId);
    if (entry.http === null) return false;
    await entry.http(request, response, subpath);
    return true;
  }

  async function stop(appId) {
    const entry = instances.get(appId);
    if (!entry) return;
    instances.delete(appId);
    if (entry.dispose) {
      try {
        await entry.dispose();
      } catch {
        /* 清理异常不阻断装卸流程 */
      }
    }
  }

  async function stopAll() {
    const ids = [...instances.keys()];
    for (const id of ids) await stop(id);
  }

  return { call, handleHttp, stop, stopAll };
}
