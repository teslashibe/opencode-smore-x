# S’more X for OpenCode

Type `/smore-x` in OpenCode Desktop or press **Option+Shift+O**. Build a list from X searches and write your own replies. **Sending replies or DMs requires a S’more account with X connected.** Each message needs a separate review and confirmation.

You can [try the Outbox locally](#try-the-outbox-locally) without signing in to S’more. In **Manual review** you can edit, dictate and copy drafts. The plugin reads a local file and never sends those drafts to chat or X.

## Install on macOS

Use OpenCode Desktop with GUI plugin contract 1.22 or later. Browser sign-in uses Python 3 and macOS Keychain. The terminal client alone does not display the panel.

```sh
git clone https://github.com/teslashibe/smore-x.git
cd smore-x
sh install.sh
```

Keep the checkout where you installed it. The script links its `gui` folder to `~/.config/opencode/plugins/smore-x` or uses `OPENCODE_CONFIG_DIR` if set. It removes the previous `smore-outreach` link only if it points to this checkout. Other installations stay in place. No dependency install is needed to use the plugin.

Restart OpenCode Desktop and review the **S’more X** permission prompt. Workspace access saves lists and drafts. Microphone and server RPC access support optional dictation. Process access starts a temporary local browser callback for sign-in. Network access connects to S’more, and Secrets stores your authorization in Keychain.

Never paste access tokens, cookies or passwords into a queue. Keep searches, drafts, notes and receipts out of version control. Add this pattern to the workspace’s `.gitignore` before creating a real queue.

```gitignore
.opencode/outreach-*.json
```

## Build a list

1. Open a local workspace and choose **Sign in to S’more** in the panel. Approve both browser requests with the same S’more account and workspace. One grants search access. The other grants access to your X connections, replies, follow-up DMs and drafts.
2. In **Lists**, name a list, enter up to five searches on separate lines, and save it. Each search can contain operators such as `from:example`.
3. Choose **Tick now** to look for recent posts. Each search page uses S’more credits, even when it finds nothing new. A tick requests at most five pages and keeps up to 25 posts by default.
4. Open a post to write a reply. New posts start with a blank reply. The queue opens newest first and preserves existing edits, skips and receipts on later ticks.

The plugin saves lists in `.opencode/outreach-lists.json` and combines their matches by post ID in `.opencode/outreach-queue.json`. Choose hourly updates on a list to run searches while that local folder is active in Desktop. Each folder and account needs its own approval. An interrupted paid search pauses hourly updates. Check credit usage before starting again.

## Send through S’more

1. Connect your X account in S’more. Check the selected sender in the panel.
2. Type or dictate a public reply of up to 280 weighted characters. Leave links out. Choose **Review & send** and check the exact message, sender, recipient and post URL.
3. Confirm only when ready. The plugin saves a unique request key before submitting once. Submission and up to eight automatic delivery checks use workspace credits. If the response is lost, the message stays locked. After reopening the folder, use **Check delivery** for a single paid receipt lookup. Checking delivery uses the saved key and never resubmits the message.
4. A follow-up DM requires a delivered public reply, explicit recipient opt-in and another confirmation. DMs can contain up to 4,000 characters.

### Settings and learning

Open the header gear to change the hourly default for new lists, the maximum posts per tick (1–100), learning and the number of confirmed replies needed for personalization (minimum 1, default 100).

Learning starts enabled. **Send & learn** opens a five-minute review in your browser. Check the workspace, sender, target post, reply, thread and notes. Choose **Allow send & learning** to authorize this one reply. Keep the panel open until it shows a delivery status. Cancel in the browser or panel to keep editing without sending.

After delivery, S’more saves the final public reply, verified post, thread context and notes. Only the reply text is used to personalize drafts. Unsent drafts, uncertain messages and DMs never count. Turn learning off to send without adding an example. This also turns off personalized drafting.

Once the selected sender reaches the threshold, choose **Draft with prose-1** on an empty reply and enter a point to include. This uses S’more credits. Check the suggestion before sending. Drafting never sends anything.

## Try the Outbox locally

From the repository folder, run the following commands to create a separate workspace with two fictional posts.

```sh
demo=$(mktemp -d "$HOME/OutreachDemo.XXXXXX")
mkdir "$demo/.opencode"
cp examples/outreach-queue.json "$demo/.opencode/"
printf 'Open this folder in OpenCode Desktop: %s\n' "$demo"
```

1. Open the printed folder in OpenCode Desktop and start a local session.
2. Type `/smore-x` in the composer and select the command. You can also press **Option+Shift+O**.
3. Edit the draft, then select **Copy reply**. Edits save in the workspace. Copying leaves the draft pending.
4. Select **Lists** to see all drafts. Choose **Skip** to set one aside. Find it under **Skipped** to restore it.

The sample URLs are placeholders. Use real post links and matching author handles in your own queue.

### Review your own drafts locally

In a local workspace, create `.opencode/outreach-queue.json` using the [example](examples/outreach-queue.json). Keep `"delivery": "manual"` and omit `sender`. Give every post a unique ID and a distinct X status URL. Include the original text and a draft reply. You can also have your agent prepare this file. Manual queues stay copy-only even after sign-in. Start a list in a separate folder if you want to send directly.

> Make a manual X outbox from the posts I provide. Use the example queue format, one draft per post. Keep the original text and URLs. Write the queue only if no queue exists. Never send, schedule or approve a message.

Use **Dictate** or **Command+Option+M** to edit the selected field by voice. Dictation uses OpenCode’s speech services. Press Escape to discard a recording. **Notes** are saved with the draft.

## Update or remove

To update, run `git pull --ff-only` and `sh install.sh` in the checkout. Reload S’more X in **Settings → Extensions → Plugins**. The command `/smore-x` and shortcut **Option+Shift+O** stay the same.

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
