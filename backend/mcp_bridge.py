"""Local stdio transport. The client process only needs the bundled standard library."""
import http.client
import json
import sys
from pathlib import Path


BOOK_INSTRUCTIONS = (
    '用户提供的本地图片用 add_book_image 直接设置为封面或插入台词之间。'
    '从 EPUB 制作时先 inspect_epub，核对第一章之前的所有分段，遇到卷首图在第一章设置 include_front=true，编排完每章后用 add_epub_artwork 带入对应扉页和正文插图，报告无法匹配的章节。'
    '制作有声书时，除非用户要求原样导入或纯文本，先查 workspace_info 和 list_voices，按音色兼容的模型逐句安排表演。'
    '结合说话人、动作、前后回应判断语气、声音、停顿，有依据时主动添加，不要机械地每句都加。'
    'V5 先用 speech_tags 核对词典。语气放在受影响文字前，声音放在实际发声处，停顿放在语义断点。'
    'V4 系列不用行内标签，用 lines[].params.style 表达情绪和发声方式，必要时拆句，用 gap 设置句后静音秒数。'
    '混合模型逐句处理。保留原文，不把舞台说明写进台词。渲染前用 review_performance 检查，按需用 edit_lines 修正。'
)


def call_app(profile, method, params):
    session = json.loads((profile / '.mcp-session.json').read_text('utf8'))
    conn = http.client.HTTPConnection('127.0.0.1', int(session['port']), timeout=300)
    try:
        conn.request('POST', '/mcp-local', json.dumps(dict(method=method, params=params)),
                     {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + session['key']})
        response = conn.getresponse()
        if response.status != 200:
            raise OSError('Unavailable')
        return json.loads(response.read())
    finally:
        conn.close()


def dispatch(request, profile):
    if not isinstance(request, dict) or request.get('jsonrpc') != '2.0' or not isinstance(request.get('method'), str):
        return dict(jsonrpc='2.0', id=None, error=dict(code=-32600, message='Invalid request'))
    if 'id' not in request:
        return None
    result = dict(jsonrpc='2.0', id=request['id'])
    method = request['method']
    params = request.get('params', {})
    if not isinstance(params, dict):
        result['error'] = dict(code=-32602, message='Invalid params')
    elif method == 'initialize':
        versions = ('2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05')
        requested = params.get('protocolVersion')
        result['result'] = dict(protocolVersion=requested if requested in versions else versions[0],
                                capabilities={'tools': {}}, instructions=BOOK_INSTRUCTIONS,
                                serverInfo=dict(name='trail-of-voices', version='0.7.0'))
    elif method == 'ping':
        result['result'] = {}
    elif method in ('tools/list', 'tools/call'):
        try:
            result['result'] = call_app(profile, method, params)
        except (OSError, ValueError, KeyError, http.client.HTTPException):
            result['error'] = dict(code=-32001, message='请启动声の軌跡并开启 MCP 服务，切换数据目录后需更新配置。')
    else:
        result['error'] = dict(code=-32601, message='Method not found')
    return result


if __name__ == '__main__':
    for line in sys.stdin.buffer:
        try:
            reply = dispatch(json.loads(line), Path(sys.argv[1]))
        except (ValueError, UnicodeError):
            reply = dict(jsonrpc='2.0', id=None, error=dict(code=-32700, message='Parse error'))
        if reply is not None:
            print(json.dumps(reply, allow_nan=False), flush=True)
