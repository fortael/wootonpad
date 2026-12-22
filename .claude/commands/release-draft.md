---
description: Bump the version, push it to main, and leave a draft GitHub release with notes, ready to publish
argument-hint: "[version, e.g. 0.13.0]"
---

Prepare a release up to the last click: the version is bumped and pushed, and a
**draft** release with its notes waits on GitHub. The user publishes it.

Invoking this command is the user's go-ahead to commit the version bump and push
`main`. It is not a go-ahead to publish the release, to push a tag, or to touch
anything else on GitHub.

Publishing creates the tag `v{version}`, and the tag starts
`.github/workflows/release.yml`, which builds Mac, Windows and Linux and attaches them
to the release. So everything the release should contain has to be on
`origin/main` **before** the draft exists, the version bump included.

## Steps

1. **Check the ground.** On `main`, nothing uncommitted (`git status --short`
   empty), and `npm test` passes. If any of it fails, stop and say what.

2. **Pick the version.** `$ARGUMENTS` if given, else propose one from
   `git describe --tags --abbrev=0` (a minor step for new features, a patch for
   fixes only) and ask. It must be `MAJOR.MINOR.PATCH` and greater than the last
   tag. Make sure neither the tag nor a release of that name exists yet:
   `git ls-remote --tags origin v{version}`.

3. **Write the notes** exactly as `.claude/commands/release.md` says (English,
   Highlights / Added / Changed / Fixed, every commit since the last tag). Save
   them to a file in the scratchpad and show them in the chat.

4. **Bump and push.**
   ```bash
   npm version {version} --no-git-tag-version
   git add package.json package-lock.json
   git commit -m "chore: bump version to {version}"
   git push origin main
   ```
   End the commit message with the attribution line this session uses. Then
   check `git rev-list --count origin/main..main` is 0.

5. **Create the draft**, never published:
   - With `gh` (if `command -v gh` finds it and `gh auth status` passes):
     `gh release create v{version} --draft --target main --title v{version} --notes-file {notes}`
   - Without it, in the built-in browser at
     `https://github.com/dabbleton/wootonpad/releases/new`: if a sign-in page
     comes up, ask the user to sign in and wait. Tag → type `v{version}` →
     **Create new tag**; Target `main`; title `v{version}`; paste the notes into
     the description; **Save draft**. Never press **Publish release**.

6. **Verify** the draft is on the releases page with the right tag, title and
   notes, and report its link. Say that publishing it creates the tag and
   starts the Mac, Windows and Linux builds.

If anything goes wrong after the push, do not undo the push: report where it
stopped. A wrong draft is deleted from its edit page (**Discard draft**); no tag
exists until it is published.
