"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.notebookHandler = notebookHandler;
exports.default = handler;
const quota_js_1 = require("../server/quota.js");
const doubao_js_1 = require("../server/doubao.js");
const node_events_1 = require("node:events");
const requesty_js_1 = require("../server/requesty.js");
const models_js_1 = require("../shared/models.js");
async function readInput(req) {
    if (!String(req.headers['content-type']).startsWith('application/json'))
        throw new requesty_js_1.ServiceError(415, '请使用网页提交题目。');
    let raw = req.body;
    if (raw === undefined) {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
            size += chunk.length;
            if (size > 4000000)
                throw new requesty_js_1.ServiceError(413, '题目或图片超出大小限制。');
            chunks.push(chunk);
        }
        raw = Buffer.concat(chunks).toString();
    }
    if (Buffer.byteLength(typeof raw === 'string' ? raw : JSON.stringify(raw)) > 4000000)
        throw new requesty_js_1.ServiceError(413, '题目或图片超出大小限制。');
    if (typeof raw !== 'string')
        return raw;
    try {
        return JSON.parse(raw);
    }
    catch {
        throw new requesty_js_1.ServiceError(400, '题目提交格式有误。');
    }
}
function frame(event, value) {
    return 'event: ' + event + '\ndata: ' + JSON.stringify(value) + '\n\n';
}
function notebookHandler(key, timeoutMs = 120000, config = process.env, allowedOrigins, quotaGate) {
    return async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        const send = (status, data) => {
            res.statusCode = status;
            res.end(JSON.stringify(data));
        };
        if (req.method === 'GET')
            return send(200, { models: key ? models_js_1.models : [] });
        if (req.method !== 'POST')
            return send(405, { message: '请求方式不受支持。' });
        let stage = 'input';
        const origin = req.headers.origin;
        try {
            const trusted = allowedOrigins ? allowedOrigins.has(origin) : ['http://' + req.headers.host, 'https://' + req.headers.host].includes(origin);
            if (!origin || !trusted)
                throw new requesty_js_1.ServiceError(403, '请从当前网页发起解析。');
            const body = await readInput(req);
            if (body?.model === 'doubao')
                (0, doubao_js_1.validateDoubaoInput)(body);
            else
                (0, requesty_js_1.validateInput)(body);
            const controller = new AbortController();
            const abort = () => {
                if (!res.writableEnded)
                    controller.abort();
            };
            res.once('close', abort);
            try {
                const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
                if (body.model === 'doubao' ? (!config.DOUBAO_API_KEY || !config.DOUBAO_MODEL_ID) && !key : !key)
                    throw new requesty_js_1.ServiceError(503, '当前环境尚未配置所选模型。');
                stage = 'quota';
                const handledByGate = quotaGate ? await quotaGate(req, body, signal) : false;
                if (!handledByGate)
                    await (0, quota_js_1.countRequest)(config, body);
                signal.throwIfAborted();
                if (res.destroyed)
                    return;
                const streaming = req.headers.accept?.includes('text/event-stream');
                function startStream() {
                    if (res.headersSent)
                        return;
                    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
                    res.setHeader('Cache-Control', 'no-store, no-transform');
                    res.setHeader('X-Accel-Buffering', 'no');
                    res.flushHeaders();
                }
                const onDelta = streaming ? async (text) => {
                    signal.throwIfAborted();
                    startStream();
                    if (!res.write(frame('delta', { text })))
                        await (0, node_events_1.once)(res, 'drain', { signal });
                } : undefined;
                stage = body.model === 'doubao' ? 'doubao' : 'requesty';
                const doubaoConfig = key && !config.REQUESTY_API_KEY ? { ...config, REQUESTY_API_KEY: key } : config;
                const run = repair => body.model === 'doubao' ? (0, doubao_js_1.generateDoubao)(doubaoConfig, body, signal, onDelta, repair) : (0, requesty_js_1.generate)(key, body, signal, onDelta, repair);
                let result;
                try {
                    result = await run('');
                }
                catch (error) {
                    if (!(error instanceof requesty_js_1.LessonFormatError))
                        throw error;
                    signal.throwIfAborted();
                    if (streaming && res.headersSent)
                        res.write(frame('reset', {}));
                    result = await run('\n上一次输出需要补全讲解结构。按原题核对，保留正确内容，只输出完整 JSON。hint、answer、check 各为一段非空文字，steps 为一个非空字符串数组。上一版内容如下：\n' + error.previous);
                }
                const { lesson } = result;
                if (res.destroyed)
                    return;
                if (streaming) {
                    startStream();
                    res.end(frame('complete', lesson));
                }
                else
                    send(200, lesson);
            }
            finally {
                res.off('close', abort);
            }
        }
        catch (error) {
            if (res.destroyed)
                return;
            const isServiceErr = error instanceof requesty_js_1.ServiceError || (error instanceof Error && error.name === 'ServiceError' && typeof error.status === 'number');
            if (!isServiceErr) {
                console.error('Notebook request failed', { stage, type: error.name, code: error.code,
                    cause: error.cause?.code, region: process.env.VERCEL_REGION });
            }
            const message = isServiceErr ? error.message : '模型连接中断或超时，原稿已保留。';
            const code = isServiceErr && typeof error.code === 'string' ? error.code : undefined;
            if (res.headersSent)
                res.end(frame('error', { message, ...(code ? { code } : {}) }));
            else
                send(error.status || 502, { message, ...(code ? { code } : {}) });
        }
    };
}
function handler(req, res) {
    return notebookHandler(process.env.REQUESTY_API_KEY, 115000)(req, res);
}
