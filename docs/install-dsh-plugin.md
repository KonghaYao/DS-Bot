# Install the DeepSeek Harness plugin

The plugin lives in this repository at `integrations/dsh-lightflow`. Installing
it takes two parts: the `lightflow` executable, and the DSH bundle that exposes
it to agents and to the right-sidebar **Workflows** panel.

## 1. Install the `lightflow` binary

With [mise](https://mise.jdx.dev/):

```bash
mise use -g github:KonghaYao/lightflow@0.2.0
lightflow --version
```

Or download the archive for your platform from
[GitHub Releases](https://github.com/KonghaYao/lightflow/releases), verify its
checksum, and put the extracted `lightflow` somewhere on `PATH`. Building from
source works too (`cargo build --release`); the binary is
`target/release/lightflow`.

The plugin resolves the executable in this order:

1. the bundle config `binary`
2. `LIGHTFLOW_BIN`
3. `~/.local/bin/lightflow`
4. `~/.local/share/mise/shims/lightflow`
5. `~/.cargo/bin/lightflow`
6. `/opt/homebrew/bin/lightflow`
7. `/usr/local/bin/lightflow`
8. `lightflow` on the process `PATH`

The extra paths matter because the DSH desktop process often does not inherit a
login shell's `PATH`. If none of these match, set `binary` (see
[Configuration](#configuration)) or export `LIGHTFLOW_BIN` for the DSH process.

## 2. Install the DSH bundle

The bundle is a package inside this repository, not the repository root, so the
Git install spec names the subdirectory with `#path:`.

### Desktop app

1. Open **Plugins** in the DSH sidebar.
2. Choose **Add plugin**.
3. Paste this spec and confirm:

   ```text
   github:KonghaYao/lightflow#path:/integrations/dsh-lightflow
   ```

4. Wait for **`@konghaoyao/dsh-lightflow`** to install, then make sure the
   bundle and its `lightflow` plugin row are enabled.

### Web or custom CLI profile

```bash
dsh plugin --profile web add \
  'github:KonghaYao/lightflow#path:/integrations/dsh-lightflow'
```

Then enable the `@konghaoyao/dsh-lightflow` bundle in **Plugins**. The desktop
profile is managed by the Electron app, so install it through the GUI rather
than `dsh plugin`.

### Local checkout

```bash
git clone https://github.com/KonghaYao/lightflow.git
cd lightflow
cargo build --release
```

Then in DSH **Plugins → Add plugin**, choose the absolute directory
`<repo>/integrations/dsh-lightflow`, or call `plugin_manager` `install_bundle`
with that directory from an agent session.

## 3. Configuration

The bundle ships with:

```yaml
- insert:
    - id: lightflow
      name: '@konghaoyao/dsh-lightflow'
      config:
        binary: ''
        dataDir: ''
```

| Key | Default and fallback |
| --- | --- |
| `binary` | `LIGHTFLOW_BIN`, common install locations, then `lightflow` on `PATH` |
| `dataDir` | `LIGHTFLOW_HOME`, then `~/.lightflow` |

An empty `dataDir` uses the CLI default and starts a detached daemon on
`127.0.0.1:8787` the first time a workflow/run/task tool runs. To isolate data
or point at a nonstandard binary, override the row in the profile patch (for
example `~/.dsh/profiles/desktop/cordis.patch.yml`):

```yaml
- id: lightflow
  name: '@konghaoyao/dsh-lightflow'
  config:
    binary: /opt/lightflow/lightflow
    dataDir: /Users/me/.lightflow
```

For a per-process override instead, start DSH with `LIGHTFLOW_BIN` and/or
`LIGHTFLOW_HOME` exported.

## 4. Verify

- In a DSH session, call `lightflow_workflow_list`. An empty list confirms the
  binary and data directory; the first call starts the daemon.
- Open the right-sidebar **Workflows** tab (or the conversation header button).
  The panel reads the same-origin routes `/lightflow/summary` and
  `/lightflow/graph`.
- `lightflow --version` should report 0.2.0 or newer. The plugin requires a CLI
  with node `content` support (0.2.0+ in this repository).

After installing or updating the bundle, reload the DSH page so the browser
loads the client half of the plugin.

## 5. Optional: install the dispatch skill

The bundle embeds the `use-lightflow` skill and registers it when the plugin
activates, so a normal bundle install is enough. It is model-invoked: ask for
“use-lightflow”, “Lightflow + herdr”, or a DAG split across several herdr
terminals. It documents the preflight, dispatch loop, worker prompt, completion
shape, parallel dispatch, and failure handling.

For a filesystem-only install without the plugin, copy the bundled directory:

```bash
mkdir -p ~/.agents/skills
cp -R integrations/dsh-lightflow/skill/use-lightflow \
  ~/.agents/skills/use-lightflow
```

Do not install both copies at once in the same profile: the runtime and
filesystem registries would offer the same skill name.

## 6. Update and uninstall

- **Update**: reinstall the same Git spec from **Plugins → Add plugin**, or use
  the bundle's update action when DSH offers it.
- **Uninstall**: remove the bundle from **Plugins**. This does not stop the
  daemon; run `lightflow stop` (or `lightflow --data-dir <dir> stop`).
- Removing the plugin does not delete `~/.lightflow` or any runs.

## Notes

- The Lightflow daemon is local, single-user, and has no push channel. The
  panel polls every 5 seconds; agents poll `lightflow_task_list` from an active
  turn.
- The bundle is Host + Web client only: no build step, no npm dependencies, no
  browser-side external requests.
- The plugin version and the CLI version are independent. The plugin talks to
  the CLI, so upgrading either side is safe as long as the CLI is at least
  0.2.0.
