/**
 * The `use-lightflow` skill, embedded in the bundle and registered at activation.
 *
 * Installing the bundle therefore installs the skill too: no copy into
 * `~/.agents/skills` is needed. The skill body stays a normal `SKILL.md` under
 * `skill/use-lightflow`, so it can still be copied out for `skill-filesystem`
 * users who do not install the bundle.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = dirname(fileURLToPath(import.meta.url));
// The bundled layout puts skill/ beside lib/ (lightflow's build/ held it two levels up).
export const SKILL_DIR = join(HERE, '..', 'skill', 'use-lightflow');
export const SKILL_PATH = join(SKILL_DIR, 'SKILL.md');
const FALLBACK_DESCRIPTION = 'Use Lightflow DAGs to dispatch tasks to herdr agents: start a run, poll waiting tasks, drive `hc send --wait`, validate results, and complete tasks.';
/**
 * Read the bundled skill and split its frontmatter from its instruction body.
 * @returns {{ name: string, description: string, content: string }}
 */
export function readSkill() {
    const text = readFileSync(SKILL_PATH, 'utf8');
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
    const meta = frontmatter?.[1] ?? '';
    const name = /^name:\s*(\S+)\s*$/m.exec(meta)?.[1] ?? 'use-lightflow';
    const description = /^description:\s*(.+?)\s*$/m.exec(meta)?.[1] ?? FALLBACK_DESCRIPTION;
    return {
        name,
        description,
        content: frontmatter === null ? text : text.slice(frontmatter[0].length),
    };
}
/**
 * Register the skill in the Host skill registry, if this Host has one.
 * @param {object} ctx - the plugin context.
 * @returns {unknown} the effect disposer, or undefined when skills are unavailable.
 */
export function registerUseLightflowSkill(ctx) {
    if (ctx?.skills === undefined || typeof ctx.skills.register !== 'function')
        return undefined;
    let skill;
    try {
        skill = readSkill();
    }
    catch (error) {
        console.warn(`[lightflow] could not read the bundled use-lightflow skill: ${error?.message ?? error}`);
        return undefined;
    }
    return ctx.effect(() => ctx.skills.register({
        name: skill.name,
        description: skill.description,
        content: skill.content,
        source: 'runtime',
        path: SKILL_PATH,
        resourceBase: { kind: 'directory', path: SKILL_DIR },
        provider: 'lightflow',
    }), 'lightflow: use-lightflow skill');
}
