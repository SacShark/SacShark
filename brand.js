// 产品名只在一个地方定：package.json 的 productName（打包、窗口标题、页面标题、提示词、通知都从这里读）。
// 版本号同样读 package.json 的 version；检查新版本去哪个 GitHub 仓库看，读 package.json 的 updateRepo（"owner/repo"，空着就不检查）。
// 内部路径不跟着改：数据文件夹 ~/.agent-desk 和环境变量 AGENT_DESK_DATA_DIR 保持原样，改了会找不到已有数据。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let pkg = {};
try { pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'package.json'), 'utf8')); } catch { /* 读不到就用默认 */ }
export const APP_NAME = String(pkg.productName || 'SacShark');
export const APP_VERSION = String(pkg.version || '0.0.0');
// 环境变量 AGENT_DESK_UPDATE_REPO 可以临时换一个仓库（测试用）
const repo = process.env.AGENT_DESK_UPDATE_REPO || pkg.updateRepo || '';
export const UPDATE_REPO = /^[\w.-]+\/[\w.-]+$/.test(repo) ? repo : '';
// 版本信息文件（官网上的 version.json）：检查更新先看它，国内也能访问；看不到再去 GitHub。环境变量 AGENT_DESK_UPDATE_FEED 可临时替换（测试用）
const feed = process.env.AGENT_DESK_UPDATE_FEED || pkg.updateFeed || '';
export const UPDATE_FEED = /^https:\/\/[^\s"'<>]+$/.test(feed) || (process.env.AGENT_DESK_UPDATE_TEST === '1' && /^http:\/\/127\.0\.0\.1:\d+\//.test(feed)) ? feed : '';
// 核对更新签名用的公钥（见 updatesig.js）。没有公钥就不自动更新，只提示有新版。测试时（更新来源是本机）可以用环境变量换一把
export const UPDATE_KEY = (process.env.AGENT_DESK_UPDATE_TEST === '1' && UPDATE_FEED.startsWith('http://127.0.0.1:') && process.env.AGENT_DESK_UPDATE_KEY) || String(pkg.updateKey || '');
