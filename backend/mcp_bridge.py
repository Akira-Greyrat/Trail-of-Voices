"""Local stdio transport. The client process only needs the bundled standard library."""
import http.client
import json
import sys
from pathlib import Path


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
                                capabilities={'tools': {}}, serverInfo=dict(name='trail-of-voices', version='0.6.9'))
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
