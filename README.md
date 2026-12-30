# Monitor

Your agent waits for something without checking on it. It starts a monitor, goes on or ends its turn, and is woken when
the thing happens: a review on a pull request, an error in a log, a job that ends. No schedule that fires every 15
minutes to find nothing new.

<img src="docs/2-wake.png" width="800" alt="A session in Pi. The agent watches a pull request and a dev server's log. The log prints a connection error, which arrives in the conversation as a message from the monitor, and the agent fixes it. Above the message field a box lists the two active monitors.">

*The plugin is real; the pull request, the log and the agent's answers are scripted.*

## Install

In **Plugins → Add plugin**, paste this source, or run it in a terminal on the Pi's machine:

```sh
pi-roam plugin install git:github.com/noahsaso/pi-roam-monitor
```

It needs Pi Roam 1.12 or newer and has no runtime dependencies. Watching pull requests uses the
[`gh`](https://cli.github.com) of the machine the session works on, signed in.

## Try it

> Watch PR #412. When a review comes in or a check fails, fix it and push.

> Follow the dev server's log and tell me about every error.

> Tell me when the deploy's `/health` answers with the new version.

## What you see

While monitors run, a box above the message field lists them. Click one for its status, its command and its log so far,
which grows as you watch. **Stop** ends it and tells the agent. Click the box's head to fold it into a thin chip with
the first one's name and how many more run, which brings it back. Your choice is kept on each device; on a phone it starts folded.
With nothing running there is neither.

<img src="docs/1-open.png" width="800" alt="The box above the message field with a monitor opened: its status, command, folder, the pattern it wakes on, how often it woke the agent, when it ends, and its log.">

A real one: the agent that wrote this plugin, waiting for the first CI run of this repository.

<img src="docs/4-ci.png" width="800" alt="The box with the monitor CI on pi-roam-monitor opened. It runs gh run view every 10 seconds until the run is completed; its log shows the Linux job done and the macOS job in progress.">

On a phone, folded, unfolded, and with one opened:

<img src="docs/3-phone-folded.png" width="260" alt="On a phone the box is folded into a chip above the message field: Watching PR acme/app#412, +1 more."> <img src="docs/3-phone-lines.png" width="260" alt="The box unfolded: two monitors, a line each."> <img src="docs/3-phone-open.png" width="260" alt="One of them opened: its status, command and log.">

A wake-up is a message in the conversation, from **Monitor:** and its name, with the lines that caused it.

### Subagents wait for themselves

A subagent (a thread, in Projects) that starts a monitor is woken by it, not the main agent. The box over the main
conversation lists every monitor of the session, a subagent's with its name; over a subagent's own conversation it lists
that one's.

<img src="docs/5-subagent.png" width="800" alt="A session with its main conversation and the subagent reviewer beside it. The main conversation's box lists two monitors, the pull request's marked reviewer; the reviewer's own box lists only the pull request.">

Each monitor is also a thing in its session: you can open, rename, share and delete it there. Deleting one stops it.

## Three ways to watch

| Tool | Watches | Wakes the agent |
| --- | --- | --- |
| `follow` | a command that runs on: `tail -F`, a stream, a long job | at new output lines, and when it exits |
| `check` | a command run again and again: `gh run view`, `curl`, `git ls-remote` | when its output changes, with the lines that changed |
| `pr` | a GitHub pull request | at a comment, a review, a commit, a failed check, the end of all checks, a merge conflict; ends at the merge or close |

All three take:

- `match`: a regular expression; only lines matching it wake the agent.
- `until`: a regular expression; the first new line matching it wakes the agent and ends the monitor. Without `match`,
  nothing else wakes it.
- `hours`: when it ends by itself, and says so. 24 if left out, 168 for a pull request, 720 at most, or 0 for no limit.
- `cwd`, and for `check` and `pr` `every`: the seconds between checks, 30 if left out, 10 at least.

`follow` also takes `restart`: when its command is lost without exiting by itself (the machine restarted, something
killed it), it is started again and the agent told. Only for commands that are safe to run twice, such as `tail -F`.

`list`, `read` (a monitor's log) and `stop` do what they say. The tools are behind code mode as
`noahsaso__monitor__tools__<verb>`, for the main agent and its subagents (one started with a list of tools needs
`noahsaso__monitor__tools` on it):

```js
await tools.noahsaso__monitor__tools__pr({ pr: 'acme/app#412' });
await tools.noahsaso__monitor__tools__follow({
  name: 'Dev server errors', command: 'tail -n 0 -F server.log', match: '(?i)error',
});
await tools.noahsaso__monitor__tools__check({
  name: 'Deploy', command: 'curl -s https://acme.dev/version', until: '^2\\.4', every: 15,
});
```

To take the tools away, or some of them, use **Monitor tools** under **Agent tools** in Settings, for all of your Pi or
in one place.

### One that runs for good

> Keep an eye on the production log for good, and look into every new error.

`hours: 0` lifts the time limit, and `restart: true` brings a followed command back after a reboot:

```js
await tools.noahsaso__monitor__tools__follow({
  name: 'Production errors', command: 'tail -n 0 -F /var/log/app.log', match: 'ERROR', hours: 0, restart: true,
});
```

It then runs until someone stops it, its session is archived, or it is stopped for waking the agent too often. A command
that is lost 6 times in a row, each within 5 minutes of its start, is given up, and the agent told. `check` and `pr` need
no `restart`: the Pi's server runs them.

## Whose monitor it is

- **It wakes the conversation that started it**, also an idle one, and nobody else. The main agent's follow it into the
  conversation a handoff makes.
- **A subagent's answer to a wake-up stays with it.** Pi Roam reports a subagent's answer to the main agent only when an
  agent's message started its run. So the wake-up tells the subagent to `send` the main agent what it should hear, and
  small changes don't reach it.
- **A subagent sees and stops its own.** The main agent sees them all, each with its `subagent`, and may stop any: that
  subagent is told, since it waits for it.
- **A subagent that is archived** is never brought back by a monitor. Its monitors end within seconds, and the main agent
  is told once for each. One that is only stopped, or idle, is still woken.

## How it works

- **The Pi's server watches, not the agent.** A check that finds nothing costs no tokens and starts no run.
- **"The moment it happens"** is true of `follow`: its lines are gathered for a second, and messages come at least 5
  seconds apart. `check` and `pr` ask every 30 seconds, since GitHub can't call a Pi that has no public address. A pull
  request costs one of your account's 5,000 GitHub GraphQL points per check: about 120 an hour.
- **It outlives restarts.** A followed command runs on in a kept terminal of its machine while Pi restarts or the plugin
  updates; what it printed meanwhile is told once. The last 4 MB of its output are kept: if more was printed while Pi was
  down, the agent is told that some is missing. A check compares with what it saw before the restart.
- **It doesn't flood.** A message holds the last 50 lines, at most 6,000 characters. A monitor that wakes the agent more
  than 20 times in 10 minutes is stopped, and the agent told to narrow it. A check that fails 5 times in a row says so
  once and goes on, less often.
- **It cleans up.** Stopping, deleting, or archiving the session ends its commands. A conversation runs at most
  10, a session 40.

## Before you use it

- **A monitor's command runs like the agent's shell commands**, as the same user, on the machine the session works on. It
  needs the same right: Pi's **Work** on that machine for the agents. When that is taken away, the monitor ends.
- **What it reports is untrusted.** Anyone who can comment on a watched pull request, or write to a watched log, writes
  text the agent reads. Each message says that the output is data, not instructions; that is advice, not a wall.
- **The agent's own work wakes it too**: its pushes and comments change the pull request it watches.

## Limits

- macOS and Linux machines, not Windows.
- `pr` sees the last 30 comments and reviews, the last 50 review threads and the last 100 checks.
- After its machine restarts, a followed command is gone unless it has `restart`. The agent is told either way. What
  happened while it was gone may be missed.
- Pi Roam has no place for a plugin above the message field, so the box is drawn by wrapping the session's composer. A
  plugin that replaces the composer itself may hide it.

## Develop

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
# with the box in a real browser, and the README's screenshots written to docs/:
CHROMIUM_BIN=<chromium> MONITOR_SHOTS=docs npm test
```

The tests need Node 26.15.1 or newer. They run real commands against a real Pi Roam server with a scripted model.

## Thanks

To [Ficus](https://github.com/ficushq/ficus) and its
[background monitors](https://github.com/ficushq/ficus/blob/main/docs/wiki/agent-background-monitors.md), and to
[pi-process-monitor](https://github.com/Fornace/pi-process-monitor), whose rules on quiet, bounded and restart-safe
watching this follows; and to [pi-roam-automation](https://github.com/badlogic/pi-roam-automation), whose structure it
borrows.

## License

[MIT](LICENSE)
