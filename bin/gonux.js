#!/usr/bin/env node
'use strict';

// 命令行入口：把 gonux <command> 转发给仓库里的 bash 脚本。
// 通过 npm 全局安装后，脚本与本文件同处一个包目录，路径保持不变。

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const REQUIRES_LINUX = true;

const COMMANDS = {
  install: {
    script: 'install.sh',
    summary: '安装 GenOffice / OneDrive（如缺失）、后台助手并打补丁（默认命令）',
  },
  uninstall: {
    script: 'uninstall.sh',
    summary: '停止并移除后台助手，还原 GenOffice 补丁',
  },
  patch: {
    script: 'patch-genoffice.sh',
    summary: '只重新打补丁（通常不需要，升级后会自动重打；需要 sudo）',
  },
  autopatch: {
    script: 'scripts/autopatch.sh',
    summary: '安装或移除升级自动重打服务：gonux autopatch install|remove',
  },
  package: {
    script: 'scripts/package.sh',
    summary: '生成自包含的发布压缩包 dist/gonux-<version>.tar.gz',
  },
};

function usage() {
  const lines = [
    '',
    '  用法: gonux <命令> [选项]',
    '',
    '  命令:',
  ];
  for (const [name, cmd] of Object.entries(COMMANDS)) {
    lines.push(`    ${name.padEnd(10)} ${cmd.summary}`);
  }
  lines.push(
    '',
    '  选项（install / uninstall / patch 通用）:',
    '    --upload-only           只上传本地改动，跳过云端差异检查',
    '    --port <端口>           助手监听端口，默认 47823',
    '    --genoffice-root <路径> GenOffice 安装目录，默认 /opt/GenOffice',
    '',
    '  安装时会检测 GenOffice 与 OneDrive，缺失则按发行版自动安装；',
    '  任一缺失且没有网络时，安装程序会直接中止。',
    '',
    '  示例:',
    '    gonux install --upload-only',
    '    sudo gonux patch',
    '    gonux uninstall',
    '',
    '  安装:',
    '    npm install -g @rongrong-drm/gonux',
    '',
  );
  console.log(lines.join('\n'));
}

function fail(message) {
  console.error(`gonux: ${message}`);
  process.exit(1);
}

function main() {
  const argv = process.argv.slice(2);
  const first = argv[0];

  if (!first || first === 'help' || first === '--help' || first === '-h') {
    usage();
    return;
  }
  if (first === '--version' || first === '-v') {
    console.log(require(path.join(ROOT, 'package.json')).version);
    return;
  }

  const name = first === 'build' ? 'package' : first;
  const command = COMMANDS[name];
  if (!command) {
    console.error(`gonux: 未知命令 "${first}"`);
    usage();
    process.exit(1);
  }

  if (REQUIRES_LINUX && process.platform !== 'linux' && name !== 'package') {
    fail(`只支持 Linux（当前系统：${process.platform}）`);
  }

  const scriptPath = path.join(ROOT, command.script);
  if (!fs.existsSync(scriptPath)) {
    fail(`找不到脚本 ${command.script}，这个 npm 包可能不完整，请重新安装`);
  }

  const env = { ...process.env };
  const passthrough = [];
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--upload-only') {
      env.GENOFFICE_ONEDRIVE_UPLOAD_ONLY = '1';
    } else if (arg === '--port' || arg === '--genoffice-root') {
      const value = argv[i + 1];
      if (!value) fail(`${arg} 需要一个参数`);
      i += 1;
      if (arg === '--port') env.GENOFFICE_ONEDRIVE_PORT = value;
      else env.GENOFFICE_ROOT = value;
    } else {
      passthrough.push(arg);
    }
  }

  const needsSudo = (name === 'patch' || name === 'autopatch') &&
    typeof process.getuid === 'function' && process.getuid() !== 0;
  const file = needsSudo ? 'sudo' : 'bash';
  const args = needsSudo ? ['bash', scriptPath, ...passthrough] : [scriptPath, ...passthrough];

  const result = spawnSync(file, args, { stdio: 'inherit', env });
  if (result.error) fail(result.error.message);
  process.exit(result.status === null ? 1 : result.status);
}

main();
