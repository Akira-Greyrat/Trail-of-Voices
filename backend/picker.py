import tkinter as tk,sys,json
from tkinter import filedialog
import ctypes
ctypes.windll.user32.SetProcessDPIAware()
root=tk.Tk()
root.withdraw()
root.attributes('-topmost',True)
kind=sys.argv[1]
if kind in ('out','refs','folder','offline','projects'):
    path=filedialog.askdirectory(parent=root,title={'out':'选择导出目录','projects':'选择新项目默认位置','refs':'选择角色参考库'}.get(kind,'选择本地资源目录'))
elif kind=='recordings':
    path=json.dumps(filedialog.askopenfilenames(parent=root, title='选择训练录音（可多选）',
        filetypes=[('录音','*.wav *.flac *.mp3 *.aac *.m4a *.ogg *.opus *.wma')]))
else:
    formats=('音视频','*.mkv *.mp4 *.flv *.mov *.webm *.m4a *.flac *.wav *.aac *.mp3 *.ogg *.ts *.avi *.mka') if kind=='source' else ('字幕','*.srt *.ass *.ssa')
    if kind=='adapter': formats=('LoRA 音色包','*.zip')
    if kind=='weights': formats=('模型权重','*.pt *.th *.ckpt')
    path=filedialog.askopenfilename(parent=root,title='选择'+formats[0],filetypes=[formats,('全部文件','*.*')])
print(path)
root.destroy()