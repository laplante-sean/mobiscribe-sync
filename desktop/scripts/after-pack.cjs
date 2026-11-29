// electron-builder afterPack: set the Windows .exe icon + version info with rcedit (normally done via Wine on Linux).
// From WSL we can run the real rcedit-x64.exe through interop; on Windows it runs natively.
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const toWin = (p) => (process.platform === 'win32' ? p : execFileSync('wslpath', ['-w', p]).toString().trim());

exports.default = async function afterPack(ctx) {
  if (ctx.electronPlatformName !== 'win32') return;
  const exe = path.join(ctx.appOutDir, `${ctx.packager.platformSpecificBuildOptions.executableName ?? ctx.packager.appInfo.productFilename}.exe`);
  const root = path.resolve(__dirname, '..');
  const rcedit = path.join(root, 'node_modules', 'rcedit', 'bin', 'rcedit-x64.exe');
  const version = ctx.packager.appInfo.version;
  const args = [
    toWin(exe),
    '--set-icon', toWin(path.join(root, 'build', 'icon.ico')),
    '--set-file-version', version,
    '--set-product-version', version,
    '--set-version-string', 'ProductName', 'MobiScribe Sync',
    '--set-version-string', 'FileDescription', 'MobiScribe Sync',
    '--set-version-string', 'CompanyName', 'MobiScribe Sync',
    '--set-version-string', 'LegalCopyright', 'Personal use',
    '--set-version-string', 'OriginalFilename', path.basename(exe),
    '--set-version-string', 'InternalName', 'MobiScribeSync',
  ];
  // A Linux cwd would be a UNC path for the Windows process; use a Windows-native one.
  execFileSync(rcedit, args, { cwd: process.platform === 'win32' ? undefined : '/mnt/c', stdio: 'inherit' });
  console.log(`  • rcedit: icon + version info set on ${path.basename(exe)}`);
};
