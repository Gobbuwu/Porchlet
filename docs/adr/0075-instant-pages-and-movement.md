# 0075. Pages answer a click at once; movement comes from the browser

- Status: Accepted (2026-12-30; spec [#299](https://github.com/Gobbuwu/Porchlet/issues/299), D10, D15, D22). Amended the same day, before any code: decision 3 lists the movements and 6 adds the door, after Gobbu asked for "animations for more things where it makes sense". Extends [ADR 0014](0014-server-side-auth.md): every full page load still renders per request, for its nonce.

## Context

No page has a loading state, so a link does nothing visible until all of the next page's data has arrived. The root layout blocks on the request (`instant = false`), which the nonce needs, and it was not known whether Next.js's instant navigation or React's `<ViewTransition>` work under that and the policy.

Measured on 2026-12-30 on `main` 22acd93 plus three test pages (Next.js 16.5.3, `next build` and `next start`, Chromium, Porchlet's own policy header). Each target waits 1.5 s for its data:

| Click to | Heading visible after |
|---|---|
| A page whose slow part sits in `<Suspense>` | 25 ms, then 8 ms |
| The same wait without `<Suspense>` | 1,524 ms |

`<ViewTransition>` ran its animation from a class in the stylesheet on each of these clicks. The browser reported no policy violation.

## Decision

1. **Every signed-in page has a frame** that needs no data: its heading area, menu and empty places. The data sits in `<Suspense>` below it. The root layout stays as ADR 0014 left it.
2. **What decides access still runs before any data shows**: a page's "not yours" is the 404 it is today, and the frame never holds a workspace's, project's or person's name.
3. **Movement** uses `<ViewTransition>` with classes from the stylesheet. At most 320 ms, 100 to 160 ms for a press, easing `cubic-bezier(.23, 1, .32, 1)`. Typing, reading and keyboard shortcuts don't move, and nothing does under `prefers-reduced-motion`. The movements:
   - opening a project: its picture and name grow from the frame into their places on the next page;
   - approving: the lamp dims, then the next file lights up;
   - sending a file: the lamp brightens with the real upload progress, then a tick draws itself;
   - a new project or invitation glows once as it appears; an archived or removed one fades and the rest close the gap;
   - the light under the page menu slides to the chosen page;
   - a wrong password or code: the door rattles while the message shows.
4. **Approve shows before the server replies** (`useOptimistic`): the lamp dims at once. A refusal brings the file back with its message. Deletes, invitations and account security never do this.
5. **Without JavaScript** every link and form works as today, without the movement.
6. **The door is the one longer movement.** After a successful log in, including the two-factor step, the door opens on a lit hall and the view moves in, about 1.2 s in all; logging out closes it in about half a second. It starts only after the server has accepted the login, the next page loads behind it, and any click or key press ends it at once. A session ends after 2 idle hours (ADR 0062), so a person may log in several times a day: the full length plays once in 12 hours per browser (a time kept in `localStorage`), and later logins get a version of about half a second.

## Consequences

- A 404 that is found after the frame has been sent can't change the response's status. The pages that answer 404 today must keep doing so on a full load; their tests stay.
- Firefox and WebKit are **unverified**; #308 runs the same checks there. A browser without view transitions changes pages without the movement.
