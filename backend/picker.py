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
elif kind in ('recording','recordings'):
    formats=[('录音','*.wav *.flac *.mp3 *.aac *.m4a *.ogg *.opus *.wma')]
    if kind=='recording':
        path=filedialog.askopenfilename(parent=root, title='导入本句录音', filetypes=formats)
    else:
        path=json.dumps(filedialog.askopenfilenames(parent=root, title='选择训练录音（可多选）',filetypes=formats))
else:
    formats=('音视频','*.mkv *.mp4 *.flv *.mov *.webm *.m4a *.flac *.wav *.aac *.mp3 *.ogg *.ts *.avi *.mka') if kind=='source' else ('字幕','*.srt *.ass *.ssa')
    if kind=='voice': formats=('音色包或音视频','*.zip *.wav *.mp3 *.flac *.ogg *.opus *.aac *.m4a *.mp4 *.mkv *.mov *.webm *.avi *.wma')
    if kind=='dictionary': formats=('日中词典 ZIP','*.zip')
    if kind=='listen': formats=('音频（自动读取同名 SRT）','*.wav *.mp3')
    if kind=='book': formats=('有声书项目 ZIP','*.zip')
    if kind=='adapter': formats=('LoRA 音色包','*.zip')
    if kind=='speechPack': formats=('语音运行包 ZIP（V5 或 V4.1）','*.zip')
    if kind=='weights': formats=('模型权重','*.pt *.th *.ckpt')
    path=filedialog.askopenfilename(parent=root,title='选择'+formats[0],filetypes=[formats,('全部文件','*.*')])
print(path)
root.destroy()
