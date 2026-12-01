# Porchlet

A self-hosted client portal: a freelancer (workspace owner) shares projects and files with clients.
This glossary names the domain's concepts; decisions live in `docs/adr`.

## Language

**Form answer**:
The message a posted form gets back: an error or a notice from the fixed message list, shown on the
form that was posted, or at the top of the page when that form isn't on it.
_Avoid_: flash message, form state, form result

**Workspace action**:
A signed-in write to a workspace from a posted form (creating, renaming, inviting, accepting an
invitation, and from M3 uploading and approving). One module runs its steps in a fixed order: ID
check, signed-in check, field checks, the database call, then the form answer.
_Avoid_: mutation, handler, workspace write helper

