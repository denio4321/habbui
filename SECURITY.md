# Security policy

Habbui runs inside the Habbo client with the player's session, so security issues matter. Examples: a way for a
module or a web page to run code in Studio without the user's consent, the install review being bypassed, or the
SDK leaking session data.

## Reporting

Please **don't open a public issue**. Use GitHub's private reporting:
[Report a vulnerability](https://github.com/denio4321/habbui/security/advisories/new).

Include the Habbui and Studio versions, the client build, and steps to reproduce. You'll get an answer as soon as
possible, and credit in the fix if you want it.

## Supported versions

Only the latest release of the `habbui` package and the latest Habbui Studio get fixes.

## Out of scope

Bugs in the Habbo client or servers themselves: report those to Sulake. Third-party modules installed by the user:
report them to their authors.
