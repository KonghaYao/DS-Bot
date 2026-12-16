/**
 * DSH host plugin for Lightflow.
 *
 * Registers model-facing tools that drive the local `lightflow` CLI. The CLI
 * owns the daemon and SQLite store; this plugin is only a typed adapter.
 * Lightflow has no push transport, so the model must poll the task and run
 * tools to observe progress.
 *
 * Also serves the right-sidebar panel's same-origin read-only routes
 * `GET /lightflow/summary` and `GET /lightflow/graph`; the browser never
 * contacts the daemon directly.
 */
import { createClient } from './lib/lightflow.js';
import { readGraph } from './lib/graph.js';
import { bindLightflow, setupSummary } from './lib/installer.js';
import { registerUseLightflowSkill } from './lib/skill.js';
export const name = 'lightflow';
export const inject = ['tools', 'webServer', 'skills'];
const RUN_STATUSES = ['running', 'succeeded', 'failed', 'cancelled'];
/** Same-origin routes the right-sidebar panel polls; the host also serves the Web shell from this origin. */
const SUMMARY_PATH = '/lightflow/summary';
const GRAPH_PATH = '/lightflow/graph';
export function apply(ctx, config, options = {}) {
    // `options.client` is a test seam for exercising argument handling without
    // spawning the CLI; DSH itself invokes apply(ctx, config).
    const client = options.client ?? createClient(config);
    // The bundle ships the `use-lightflow` dispatch skill; activation registers
    // it for every session in the profile.
    registerUseLightflowSkill(ctx);
    ctx.effect(() => bindLightflow(client));
    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: SUMMARY_PATH,
        handler: (req, res) => { respondSummary(req, res, client); },
    }));
    ctx.effect(() => ctx.webServer.register({
        kind: 'exact',
        path: GRAPH_PATH,
        handler: (req, res) => { respondGraph(req, res, client); },
    }));
    const definitions = [
        tool({
            name: 'lightflow_workflow_define',
            description: 'Define an immutable version of a Lightflow YAML DAG workflow, or reuse the latest version when the YAML hash is unchanged. '
                + 'Returns {name, version, hash, node_count, created}; a changed definition creates the next version. '
                + 'Start a run afterwards with lightflow_run_start.',
            parameters: objectSchema({
                yaml: {
                    type: 'string',
                    description: 'Complete workflow YAML document: name, nodes, and optional policy and input schema. '
                        + 'See the Lightflow README or examples/review.yaml for the format.',
                },
            }, ['yaml']),
            async execute(args) {
                return client.run(['workflow', 'define', '-'], requiredText(args, 'yaml'));
            },
        }),
        tool({
            name: 'lightflow_workflow_list',
            description: 'List defined Lightflow workflows with their latest version, node count, and run counts. '
                + 'Returns {workflows}.',
            parameters: objectSchema({}),
            async execute() {
                return { workflows: client.run(['workflow', 'list']) };
            },
        }),
        tool({
            name: 'lightflow_workflow_show',
            description: 'Read one workflow definition, its stored YAML, version history, and metadata. '
                + 'Omit version to read the latest version; pass a version to inspect an older immutable definition.',
            parameters: objectSchema({
                name: { type: 'string', description: 'Workflow name, e.g. review-pr.' },
                version: { type: 'integer', description: 'Optional positive workflow version; defaults to the latest.' },
            }, ['name']),
            async execute(args) {
                const command = ['workflow', 'show', requiredText(args, 'name')];
                const version = optionalVersion(args);
                if (version !== undefined)
                    command.push('--version', String(version));
                return client.run(command);
            },
        }),
        tool({
            name: 'lightflow_run_start',
            description: 'Start a run of a defined workflow, pinning the given version (default: latest) and validating input against the workflow input schema. '
                + 'Every run carries a short human-readable description of what it is for (the goal the user asked for), which the Lightflow panel shows '
                + 'in the run list, run selector, and run detail instead of only a run id, so description is required. '
                + 'Returns the new run with id, description, and status. Then poll lightflow_task_list with that run_id; Lightflow does not push notifications.',
            parameters: objectSchema({
                workflow: { type: 'string', description: 'Name of an existing workflow.' },
                description: {
                    type: 'string',
                    description: 'Short human-readable description of what this run is for: the user\'s request or goal, in the user\'s language '
                        + '(at most 2000 characters). Write the goal itself, not a run id, hash, or raw input JSON.',
                },
                version: { type: 'integer', description: 'Optional positive workflow version to pin; defaults to the latest.' },
                input: {
                    type: 'object',
                    additionalProperties: true,
                    description: 'Workflow input object; omit for {} when the workflow requires no input fields.',
                },
            }, ['workflow', 'description']),
            async execute(args) {
                const command = ['workflow', 'run', requiredText(args, 'workflow')];
                const version = optionalVersion(args);
                if (version !== undefined)
                    command.push('--version', String(version));
                command.push('--description', requiredText(args, 'description'));
                command.push('--input', '-');
                const input = optionalObject(args, 'input') ?? {};
                return client.run(command, JSON.stringify(input));
            },
        }),
        tool({
            name: 'lightflow_run_list',
            description: 'List Lightflow runs, optionally filtered by workflow and status. '
                + 'Each run carries its description. Returns {runs}. Poll this or lightflow_run_show to detect a terminal status.',
            parameters: objectSchema({
                workflow: { type: 'string', description: 'Only runs of this workflow.' },
                status: {
                    type: 'string',
                    enum: RUN_STATUSES,
                    description: 'Only runs in this state.',
                },
            }),
            async execute(args) {
                const command = ['run', 'list'];
                const workflow = optionalText(args, 'workflow');
                if (workflow)
                    command.push('--workflow', workflow);
                const status = args?.status;
                if (status !== undefined) {
                    if (!RUN_STATUSES.includes(status)) {
                        throw new Error(`status must be one of ${RUN_STATUSES.join(', ')}`);
                    }
                    command.push('--status', status);
                }
                return { runs: client.run(command) };
            },
        }),
        tool({
            name: 'lightflow_run_show',
            description: 'Read one run: description, status, progress, pinned definition, input, node timeline, and events. '
                + 'Poll while the status is running; finished runs stay readable.',
            parameters: objectSchema({
                run_id: { type: 'string', description: 'Run id from lightflow_run_start or lightflow_run_list.' },
            }, ['run_id']),
            async execute(args) {
                return client.run(['run', 'show', requiredText(args, 'run_id')]);
            },
        }),
        tool({
            name: 'lightflow_task_list',
            description: 'List waiting agent tasks, oldest first. Lightflow has no push channel, so poll this tool until a task appears. '
                + 'Use run_id to follow one run or workflow to narrow the set. Returns {tasks}. '
                + 'For each task, call lightflow_task_show, do the work outside Lightflow, then call lightflow_task_complete.',
            parameters: objectSchema({
                run_id: { type: 'string', description: 'Only tasks in this run.' },
                workflow: { type: 'string', description: 'Only tasks of this workflow.' },
            }),
            async execute(args) {
                const command = ['task', 'list'];
                const runId = optionalText(args, 'run_id');
                if (runId)
                    command.push('--run', runId);
                const workflow = optionalText(args, 'workflow');
                if (workflow)
                    command.push('--workflow', workflow);
                return { tasks: client.run(command) };
            },
        }),
        tool({
            name: 'lightflow_task_show',
            description: 'Read one task: instructions, reply_spec (allowed decision, required summary, output schema), '
                + 'upstream node results, run input, and completion state. Read this before doing the work; '
                + 'Lightflow validates your completion against reply_spec.',
            parameters: objectSchema({
                task_id: { type: 'string', description: 'Task id from lightflow_task_list.' },
            }, ['task_id']),
            async execute(args) {
                return client.run(['task', 'show', requiredText(args, 'task_id')]);
            },
        }),
        tool({
            name: 'lightflow_task_complete',
            description: 'Complete a waiting task after doing its work outside Lightflow. Send decision approve or reject plus a summary; '
                + 'include output only when reply_spec declares output fields, because the daemon validates it against the node schema. '
                + 'Optionally send free-form content as a note stored on the completed node, visible to the user in the Workflows panel '
                + 'and to downstream tasks through their upstream results. '
                + 'Completion is first-write-wins. Returns the task, run, and node ids with updated node_status and run_status.',
            parameters: objectSchema({
                task_id: { type: 'string', description: 'Task id from lightflow_task_list.' },
                decision: {
                    type: 'string',
                    enum: ['approve', 'reject'],
                    description: 'Approve or reject the task.',
                },
                summary: { type: 'string', description: 'Short explanation of the decision; required by Lightflow.' },
                output: {
                    type: 'object',
                    additionalProperties: true,
                    description: 'Structured result matching reply_spec.output.fields; omit when the task declares no output.',
                },
                content: {
                    type: 'string',
                    description: 'Optional free-form text to store on the completed node; use it for notes, findings, or a report the user can inspect later. Max 50,000 characters.',
                },
                actor: { type: 'string', description: 'Optional actor label recorded on the completion, e.g. review-agent.' },
            }, ['task_id', 'decision', 'summary']),
            async execute(args) {
                const taskId = requiredText(args, 'task_id');
                const decision = args?.decision;
                if (decision !== 'approve' && decision !== 'reject') {
                    throw new Error('decision must be "approve" or "reject"');
                }
                const summary = requiredText(args, 'summary');
                const payload = { decision, summary };
                if (args?.output !== undefined)
                    payload.output = optionalObject(args, 'output');
                if (args?.content !== undefined)
                    payload.content = requiredText(args, 'content');
                const actor = optionalText(args, 'actor');
                if (actor)
                    payload.actor = actor;
                return client.run(['task', 'complete', taskId, '--reply', '-'], JSON.stringify(payload));
            },
        }),
    ];
    ctx.effect(() => {
        const disposers = [];
        try {
            for (const definition of definitions) {
                disposers.push(ctx.tools.register(definition));
            }
        }
        catch (error) {
            disposeAll(disposers);
            throw error;
        }
        return () => disposeAll(disposers);
    });
}
/**
 * Answer `GET /lightflow/summary` with the cached daemon snapshot.
 *
 * Read-only, same-origin, and isolated from the server: any failure becomes a
 * JSON body, never an exception the HTTP carrier turns into a 400.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {ReturnType<typeof createClient>} client
 */
function respondSummary(req, res, client) {
    if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'method not allowed; use GET' }, { allow: 'GET' });
        return;
    }
    let summary;
    try {
        summary = setupSummary(client);
    }
    catch (error) {
        summary = {
            running: false,
            generated_at: new Date().toISOString(),
            error: String(error?.message ?? error),
        };
    }
    sendJson(res, 200, summary);
}
/**
 * Answer `GET /lightflow/graph?workflow=<name>&run=<id>` with the workflow
 * topology and, when a run is selected, its per-node statuses.
 *
 * Query parameters are optional: the reader picks the first workflow and then
 * the running run, else the latest one. Invalid targets answer 404/400 JSON;
 * the handler never throws to the HTTP carrier.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {ReturnType<typeof createClient>} client
 */
function respondGraph(req, res, client) {
    if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'method not allowed; use GET' }, { allow: 'GET' });
        return;
    }
    let query = {};
    try {
        const url = new URL(typeof req.url === 'string' && req.url !== '' ? req.url : GRAPH_PATH, 'http://127.0.0.1');
        query = {
            workflow: url.searchParams.get('workflow') ?? undefined,
            run: url.searchParams.get('run') ?? undefined,
        };
    }
    catch {
        query = {};
    }
    let result;
    try {
        result = readGraph(client, query);
    }
    catch (error) {
        result = {
            status: 200,
            body: {
                running: false,
                generated_at: new Date().toISOString(),
                error: String(error?.message ?? error),
            },
        };
    }
    sendJson(res, result.status, result.body);
}
function sendJson(res, status, body, headers = {}) {
    try {
        res.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            ...headers,
        });
        res.end(JSON.stringify(body));
    }
    catch (error) {
        console.warn(`[lightflow] failed to write the summary response: ${error?.message ?? error}`);
    }
}
function tool(definition) {
    return {
        ...definition,
        output: {
            schema: { type: 'object', additionalProperties: true },
            render(_args, value) {
                return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
            },
        },
    };
}
function objectSchema(properties, required = []) {
    return {
        type: 'object',
        properties,
        ...(required.length === 0 ? {} : { required }),
        additionalProperties: false,
    };
}
function requiredText(args, key) {
    const value = args?.[key];
    if (typeof value !== 'string' || value.trim() === '') {
        throw new Error(`${key} must be a non-empty string`);
    }
    return value;
}
function optionalText(args, key) {
    const value = args?.[key];
    if (value === undefined)
        return undefined;
    if (typeof value !== 'string') {
        throw new Error(`${key} must be a string`);
    }
    return value;
}
function optionalVersion(args) {
    const value = args?.version;
    if (value === undefined)
        return undefined;
    if (!Number.isInteger(value) || value < 1) {
        throw new Error('version must be a positive integer');
    }
    return value;
}
function optionalObject(args, key) {
    const value = args?.[key];
    if (value === undefined)
        return undefined;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error(`${key} must be a JSON object`);
    }
    return value;
}
function disposeAll(disposers) {
    for (const dispose of disposers.splice(0)) {
        try {
            dispose?.();
        }
        catch (error) {
            console.warn(`[lightflow] failed to dispose a tool: ${error?.message ?? error}`);
        }
    }
}
