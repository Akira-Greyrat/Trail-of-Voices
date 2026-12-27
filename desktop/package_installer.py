"""Build a per-user NSIS installer from the validated portable archive."""
import os
import shutil
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from package_preview import ROOT, EXE, OUT, PREFIX

VERSION = '0.7.1'
SETUP = OUT.with_name(OUT.stem.removesuffix('-Portable') + '-Setup.exe')


def build():
    compiler = shutil.which('makensis') or Path(os.environ['LOCALAPPDATA']) / 'tauri/NSIS/makensis.exe'
    work = ROOT / 'work'
    work.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=work) as tmp, ZipFile(OUT) as archive:
        files = []
        for item in archive.infolist():
            if not item.filename.startswith(PREFIX) or item.is_dir():
                raise ValueError(item.filename)
            name = Path(item.filename[len(PREFIX):])
            if (name.anchor or '..' in name.parts or any(ch in str(name) for ch in '$":\n\r')
                    or name.parts[0] in ('data', 'data-preview', 'resources', 'work')):
                raise ValueError(item.filename)
            archive.extract(item, tmp)
            files.append(name)
        assert Path(EXE) in files
        folders = sorted({parent for path in files for parent in path.parents if parent != Path('.')},
                         key=lambda path: len(path.parts), reverse=True)
        script = Path(tmp) / 'installer.nsi'
        script.write_text(rf'''
Unicode true
RequestExecutionLevel user
!include "MUI2.nsh"
!include "x64.nsh"
Name "声の軌跡 {VERSION}"
OutFile "{SETUP}"
InstallDir "$LOCALAPPDATA\Programs\TrailOfVoices"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\TrailOfVoicesPreview"
; Keep the prior uninstall registry identity so upgrades retain the selected directory.
InstallDirRegKey HKCU "${{KEY}}" "InstallLocation"
SetCompressor zlib
!define MUI_ICON "{ROOT}\shell\icons\icon.ico"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
Function .onInit
  ${{IfNot}} ${{RunningX64}}
    MessageBox MB_OK "需要 Windows x64"
    Abort
  ${{EndIf}}
FunctionEnd
Section
  SetOutPath "$INSTDIR"
  File /r "{Path(tmp) / PREFIX}\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${{KEY}}" "DisplayName" "声の軌跡"
  WriteRegStr HKCU "${{KEY}}" "DisplayVersion" "{VERSION}"
  WriteRegStr HKCU "${{KEY}}" "DisplayIcon" "$INSTDIR\{EXE}"
  WriteRegStr HKCU "${{KEY}}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${{KEY}}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  CreateShortcut "$SMPROGRAMS\声の軌跡.lnk" "$INSTDIR\{EXE}"
SectionEnd
Section "Uninstall"
  ReadRegStr $0 HKCU "${{KEY}}" "InstallLocation"
  StrCmp $0 "$INSTDIR" 0 keepShortcut
  DeleteRegKey HKCU "${{KEY}}"
  Delete "$SMPROGRAMS\声の軌跡.lnk"
  keepShortcut:
''' + '\n'.join(f'  Delete "$INSTDIR\\{path}"' for path in files)
                          + '\n' + '\n'.join(f'  RMDir "$INSTDIR\\{path}"' for path in folders)
                          + '\n  Delete "$INSTDIR\\Uninstall.exe"\n  RMDir "$INSTDIR"\nSectionEnd\n',
                          encoding='utf-8-sig')
        subprocess.run([compiler, '/V2', script], check=True)
        print(SETUP.name, SETUP.stat().st_size)


if __name__ == '__main__':
    build()
