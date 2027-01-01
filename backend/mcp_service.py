"""Local stdio tools with separately granted production and generation access."""
import json
import os
import logging
import secrets
import subprocess
from pathlib import Path
from mcp_workflow import Workflow, TOOLS, local_path, speech_models, SpeechRequest, single_request
import mcp_books  # register audiobook tools
if os.getenv('VOICE_STUDIO_PREVIEW') == '071':
    import mcp_cover  # register tools supported by this desktop version
import sys
from contextlib import suppress

from fastapi import HTTPException, Request
import environment as env
from common import DATA, ROOT, load, save

SESSION = DATA / '.mcp-session.json'


def tools(speech, production=False):
    entries = [
        ('list_books', '列出书名、章节数和台词总数，不包含正文。', {}, []),
        ('list_voices', '列出音色编号、名称、类型和基础模型。qwenReady 表示有可用于多语种合成的录音，不加载该音色的 LoRA 权重。', {}, []),
        ('task_status', '查询当前队列状态和最近 50 条任务的编号与状态。', {}, []),
        ('lookup_word', '查询本地日中词典。', {'word': 128}, ['word']),
    ]
    if speech or production:
        entries.append(('speech_models', '查询可用生成模型，以及多语种模型就绪状态、语言与参数。', {}, []))
    result = [dict(name=name, description=description,
                 inputSchema=dict(type='object', properties={k: dict(type='string', maxLength=v) for k, v in args.items()},
                                  required=required, additionalProperties=False),
                 annotations=dict(readOnlyHint=True, destructiveHint=False, openWorldHint=False))
            for name, description, args, required in entries]
    if speech:
        schema = SpeechRequest.model_json_schema()
        for field in schema['properties'].values():
            field.pop('default', None)
        result.append(dict(name='generate_speech', inputSchema=schema,
            description='向生成页提交一句台词，返回任务编号。多语种指定 speech_models 中已就绪的 model、language 和 list_voices 中 qwenReady 为 true 的 voice。跨语言请省略 refText。style 可用于 Irodori、IndexTTS 2.5 和 CosyVoice3，CosyVoice3 仅用 auto，style 和 refText 二选一，省略模型沿用本机日语设置。',
            annotations=dict(readOnlyHint=False, destructiveHint=False, openWorldHint=False)))
    return result + [
                spec for _, _, spec, needs_speech in TOOLS.values() if production and (speech or not needs_speech)]


def execute(params, allowed, scheduler, dictionary, enqueue, workflow=None):
    name, args = params.get('name'), params.get('arguments', {})
    if workflow and isinstance(name, str) and name in TOOLS:
        return workflow.call(name, args, allowed)
    tool = next((item for item in tools(allowed, workflow is not None) if item['name'] == name), None)
    if not tool or not isinstance(args, dict):
        raise ValueError('未知工具或未授权。')
    if name == 'generate_speech' and allowed:
        from desktop_tasks import generation_specs
        options = single_request(args)
        if len(scheduler.live) >= 10:
            raise ValueError('队列繁忙，请稍后重试。')
        return dict(task=enqueue(generation_specs(options))[0])
    schema = tool['inputSchema']
    if any(not args.get(k) for k in schema['required']) or any(
            k not in schema['properties'] or not isinstance(v, str) or len(v) > schema['properties'][k]['maxLength']
            for k, v in args.items()):
        raise ValueError('请检查工具参数。')
    if name == 'list_books':
        result = []
        for path in (DATA / 'books').glob('*/book.json'):
            book = load(path)
            chapters = book['chapters']
            result.append(dict(id=path.parent.name, title=book['title'], chapters=len(chapters),
                               lines=sum(len(c['lines']) for c in chapters)))
        return result
    if name == 'list_voices':
        import tts
        return [dict(id=item['id'], name=item['name'], kind=item['kind'], base=item.get('base', ''),
                     referenceLanguage=item.get('referenceLanguage'),
                     qwenReady=item['kind'] in ('lora','audio') and
                        tts.primary_reference(tts.directory(tts.VOICES, item['id']), item) is not None,
                     builtin=item.get('builtin', False)) for item in tts.records(tts.VOICES)]
    if name == 'speech_models':
        return speech_models()
    if name == 'lookup_word':
        return dictionary.query(args['word'])
    if name == 'task_status':
        return [dict(id=t['id'], kind=t['kind'], state=t['state']) for t in [*scheduler.live, *scheduler.recent[:50]]]
    raise ValueError('未授权。')


class Service:
    def __init__(self):
        self.revision = 0
        self.port = None
        self.secret = None

    def stop(self):
        self.secret = None
        with suppress(OSError):
            SESSION.unlink(missing_ok=True)

    def start(self, port):
        self.stop()
        self.port = port
        if env.prefs().get('mcp', {}).get('enabled') is True:
            key = secrets.token_urlsafe(32)
            save(SESSION, dict(port=port, key=key))
            self.secret = key

    def state(self):
        cfg = env.prefs().get('mcp', {})
        return dict(enabled=bool(self.secret), speech=cfg.get('speech') is True,
                    production=cfg.get('production') is True, folder=cfg.get('folder') or str(DATA/'mcp-files'),
                    config=dict(command=sys.executable, args=['-I', '-B', str(ROOT / 'backend/mcp_bridge.py'), str(DATA)]))

    def install(self, app, mutex, scheduler, dictionary, enqueue, server):
        @app.get('/api/mcp')
        def status():
            return self.state()

        @app.post('/api/mcp')
        def change(req: dict):
            with mutex:
                enabled = req.get('enabled') is True
                production = enabled and req.get('production') is True
                folder = req.get('folder') or self.state()['folder']
                if production:
                    try:
                        if folder == str(DATA/'mcp-files'):
                            Path(folder).mkdir(exist_ok=True)
                        folder = local_path(folder)
                        if not folder.is_dir() or folder == folder.parent:
                            raise ValueError()
                    except (TypeError, ValueError, OSError):
                        raise HTTPException(400, '请为 MCP 选择本机的一个工作目录')
                env.change(mcp=dict(enabled=enabled, speech=enabled and req.get('speech') is True,
                                    production=production, folder=str(folder)))
                self.start(self.port)
                return self.state()

        @app.post('/api/mcp/open')
        def open_folder():
            state = self.state()
            folder = Path(state['folder'])
            if not state['production'] or not folder.is_dir():
                raise HTTPException(400, '工作目录不可用')
            os.startfile(folder)
            return {'ok': True}

        @app.post('/mcp-local')
        def call(request: Request, req: dict):
            with mutex:
                if (not self.secret or request.headers.get('origin') or
                        request.headers.get('host') != f'127.0.0.1:{self.port}' or
                        not secrets.compare_digest(request.headers.get('authorization', '').encode(), ('Bearer ' + self.secret).encode())):
                    raise HTTPException(403)
                state = self.state()
                allowed = state['speech']
                if req.get('method') == 'tools/list':
                    return dict(tools=tools(allowed, state['production']))
                if req.get('method') != 'tools/call' or not isinstance(req.get('params'), dict):
                    raise HTTPException(400)
                params = req['params']
                name = params.get('name')
                if not isinstance(name, str):
                    raise HTTPException(400)
            try:
                if state['production'] and (name in TOOLS or name == 'speech_models'):
                    workflow = Workflow(server, state['folder'])
                    result = execute(params, allowed, scheduler(), dictionary, enqueue, workflow)
                    if name in TOOLS and not TOOLS[name][2]['annotations']['readOnlyHint']:
                        with mutex:
                            self.revision += 1
                else:
                    with mutex:
                        result = execute(params, allowed, scheduler(), dictionary, enqueue)
                return dict(content=[dict(type='text', text=json.dumps(result, ensure_ascii=False))])
            except HTTPException as exc:
                message = str(exc.detail)
            except (ValueError, OSError, subprocess.TimeoutExpired) as exc:
                message = str(exc)
            except Exception:
                logging.exception('MCP tool failed')
                message = '调用失败，请检查参数和本地资源。'
            return dict(isError=True, content=[dict(type='text', text=message[:1000])])
