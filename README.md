# S’more X for OpenCode

**Sending replies or DMs requires a S’more account with X connected.** In OpenCode Desktop, type `/outreach` to open the Outbox. Review each post alongside your draft, then approve the exact message you want your pinned session to send.

You can [try the Outbox locally](#try-the-outbox-locally) without signing in to S’more. In **Manual review** you can edit, dictate and copy drafts. The plugin reads a local file and never sends those drafts to chat or X.

![OpenCode Desktop showing an example X post, an editable reply, and the Copy reply button](docs/outbox.png)

## Install on macOS

Tested with OpenCode Desktop 2.6.6 on Apple Silicon. This plugin adds a desktop panel. The terminal client alone does not display it.

```sh
git clone https://github.com/teslashibe/opencode-smore-x.git
cd opencode-smore-x
sh install.sh
```

Keep the checkout where you installed it. The script links its `gui` folder to `~/.config/opencode/plugins/smore-outreach` or uses `OPENCODE_CONFIG_DIR` if set. It leaves existing installations alone. The internal ID stays `smore-outreach` for compatibility. No dependency install is needed to use the plugin.

Restart OpenCode Desktop and review the **S’more X** permission prompt. OpenCode asks for workspace writes to save drafts, server writes to pass approvals to your pinned session, and microphone access for dictation. Enable the plugin if you trust it. You can type without using the microphone.

Never paste access tokens, cookies or passwords into a queue. Keep drafts, notes and session pins out of version control. Add this pattern to the workspace’s `.gitignore` before creating a real queue.

```gitignore
.opencode/outreach-*.json
```

## Send through S’more

1. Connect the X account you want to send from in S’more. Use an OpenCode session with permission to send through the S’more X API. The installer does not sign you in or grant that permission.
2. Open the workspace where your agent prepared `.opencode/outreach-queue.json` for that X account. The plugin reads this file to show posts and drafts. It does not fetch your timeline.
3. Type `/outreach` and choose **Pin session**. Select the authorized session for this workspace.
4. Choose **Review & send**. Check the sender, recipient, text and pinned session before confirming. **In chat** means the session received your request. Look for **Sent on X** and the delivery receipt before treating it as sent. If the result is unclear, check the pinned chat before trying again.

A follow-up DM requires a delivered public reply, explicit recipient opt-in and separate confirmation. **Refine with prose-1** shares edits and notes with the pinned session and requires your team’s drafting setup.

## Try the Outbox locally

From the repository folder, run the following commands to create a separate workspace with two fictional posts.

```sh
demo=$(mktemp -d "$HOME/OutreachDemo.XXXXXX")
mkdir "$demo/.opencode"
cp examples/outreach-queue.json "$demo/.opencode/"
printf 'Open this folder in OpenCode Desktop: %s\n' "$demo"
```

1. Open the printed folder in OpenCode Desktop and start a local session.
2. Type `/outreach` in the composer and select the command. You can also press **Option+Shift+O**.
3. Check for **Manual review** above the post. Edit the draft, then select **Copy reply**. Edits save in the workspace. Copying leaves the draft pending.
4. Select **Outbox** to see all drafts. Choose **Skip** to set one aside. Find it under **Skipped** to restore it.

The sample URLs are placeholders. Use real post links and matching author handles in your own queue.

### Review your own drafts locally

In a local workspace, create `.opencode/outreach-queue.json` using the [example](examples/outreach-queue.json). Keep `"delivery": "manual"` and omit `sender`. Give every post a unique ID and a distinct X status URL. Include the original text and a draft reply. You can also have your agent prepare this file.

> Make a manual X outbox from the posts I provide. Use the example queue format, one draft per post. Keep the original text and URLs. Write the queue only if no queue exists. Never send, schedule or approve a message.

Use **Dictate** or **Command+Option+M** to edit the selected field by voice. Dictation uses OpenCode’s speech services. Press Escape to discard a recording. **Notes** are saved with the draft.

## Update or remove

If you cloned `opencode-x-outreach` from GitHub, keep that folder and run these commands inside it once.

```sh
git remote set-url origin https://github.com/teslashibe/opencode-smore-x.git
git pull --ff-only
```

Restart OpenCode Desktop. The existing link, saved settings, drafts and `/outreach` command still work. For future updates, run `git pull --ff-only` and restart Desktop.

Run `sh install.sh --uninstall` before moving or deleting the checkout. It removes only the link pointing to this copy. Your workspace files stay in place.

## Development

With Bun installed, run the checks from the repository root.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun test
```

For a full macOS check, install the matching OpenCode CLI and Desktop app in `/Applications`, then run `bun run test:desktop`. The test uses a temporary profile, a loopback server, fixture drafts and a local recording model. It does not send anything to X.

## License

[MIT](LICENSE)
