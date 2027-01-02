#!/usr/bin/env node
// 只核对公开的构建配置和 Actions Secret 名称。此脚本不读取签名内容、不推送标签。
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const required = {
  Windows: ['WINDOWS_CERTIFICATE', 'WINDOWS_CERTIFICATE_PASSWORD'],
  macOS: ['APPLE_CERTIFICATE', 'APPLE_CERTIFICATE_PASSWORD', 'APPLE_SIGNING_IDENTITY'],
  notarization: ['APPLE_ID', 'APPLE_PASSWORD', 'APPLE_TEAM_ID'],
  updater: ['TAURI_SIGNING_PRIVATE_KEY'],
};

function readProject() {
  const read = name => fs.readFileSync(path.resolve(__dirname, '../..', name), 'utf8');
  const tauri = JSON.parse(read('src-tauri/tauri.conf.json'));
  return {
    version: JSON.parse(read('package.json')).version,
    tauri: tauri.version,
    cargo: read('src-tauri/Cargo.toml').match(/^version\s*=\s*"([^"]+)"/m)?.[1],
    pubkey: tauri.plugins?.updater?.pubkey,
    endpoints: tauri.plugins?.updater?.endpoints,
    zh: read('CHANGELOG.zh-CN.md'),
    en: read('CHANGELOG.md'),
  };
}

function listSecretNames(repo, run = spawnSync) {
  const result = run('gh', ['secret', 'list', '--repo', repo, '--json', 'name'],
    { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (result.status === 0) {
    try {
      const rows = JSON.parse(result.stdout);
      if (Array.isArray(rows) && rows.every(row => typeof row?.name === 'string')) {
        return rows.map(row => row.name);
      }
    } catch { /* 禁止将原始响应带入日志。 */ }
  }
  throw Error('无法核对仓库的 Actions Secret 名称，请检查 gh 登录、权限和网络。');
}

function inspectReadiness(project, repo, names) {
  const { version, cargo, tauri, pubkey, endpoints } = project;
  const issues = [];
  if (!version || cargo !== version || tauri !== version) issues.push('应用版本不一致');
  for (const lang of ['zh', 'en']) {
    if (!project[lang].split(/\r?\n/).some(line => line.split(' - ')[0] === '## [' + version + ']')) {
      issues.push('缺少当前版本的发布说明 ' + lang);
    }
  }
  const prefix = 'https://github.com/' + repo + '/releases/';
  if (typeof pubkey !== 'string' || !pubkey.trim()) issues.push('缺少更新公钥');
  if (!Array.isArray(endpoints) || !endpoints.length ||
    !endpoints.every(url => typeof url === 'string' && url.startsWith(prefix))) {
    issues.push('更新地址与目标仓库不匹配');
  }
  const missing = Object.values(required).flat().filter(name => !names.includes(name));
  return { issues, missing, passwordPresent: names.includes('TAURI_SIGNING_PRIVATE_KEY_PASSWORD') };
}

if (require.main === module) {
  const repo = 'brucewang5638/privacy-cockpit';
  try {
    const project = readProject();
    const result = inspectReadiness(project, repo, listSecretNames(repo));
    console.log(repo, project.version, '仅预检公开配置和仓库级名称，证书有效性及密钥配对仍需正式签名验证。');
    for (const issue of result.issues) console.error(issue);
    for (const [group, keys] of Object.entries(required)) {
      const missing = keys.filter(name => result.missing.includes(name));
      console.log(group, missing.length ? '缺少 ' + missing.join('、') : '名称齐全');
    }
    if (!result.passwordPresent) console.log('若更新私钥有口令，需另配 TAURI_SIGNING_PRIVATE_KEY_PASSWORD。');
    if (result.issues.length || result.missing.length) process.exitCode = 1;
  } catch (error) {
    console.error(error.message.startsWith('无法核对') ? error.message : '无法读取本地发布配置。');
    process.exitCode = 2;
  }
}

module.exports = { inspectReadiness, listSecretNames, readProject, required };
