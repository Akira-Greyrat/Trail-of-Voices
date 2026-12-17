import tkinter as tk,sys
from tkinter import filedialog
import ctypes
ctypes.windll.user32.SetProcessDPIAware()
root=tk.Tk()
root.withdraw()
root.attributes('-topmost',True)
kind=sys.argv[1]
if kind in ('out','refs','folder','offline','projects'):
    path=filedialog.askdirectory(parent=root,title={'out':'选择导出目录','projects':'选择新项目默认位置','refs':'选择角色参考库'}.get(kind,'选择本地资源目录'))
else:
    formats=('音视频','*.mkv *.mp4 *.flv *.mov *.webm *.m4a *.flac *.wav *.aac *.mp3 *.ogg *.ts *.avi *.mka') if kind=='source' else ('字幕','*.srt *.ass *.ssa')
    if kind=='weights': formats=('模型权重','*.pt *.th *.ckpt')
    path=filedialog.askopenfilename(parent=root,title='选择'+formats[0],filetypes=[formats,('全部文件','*.*')])
print(path)
root.destroy()