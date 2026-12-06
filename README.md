# Tournament Platform — Red Mobile + Shareable Invite Links

This version keeps the Firebase-backed tournament platform and adds shareable tournament invitation links.

## Invite links

Admins can open a tournament's Admin Center and use **Copy invite link**. The link uses the tournament's join code, for example:

`https://your-site.example/?join=ABC123`

When a recipient opens the link:
- If already signed in, they are automatically added to that tournament and the tournament opens.
- If not signed in, the invitation is remembered while they sign in or create an account; after authentication, they are automatically joined.
- If the administrator opens their own invite link, the app opens the tournament without changing their admin role.

## Local testing

With Live Server, the copied link will use your local address such as `http://127.0.0.1:5500/?join=ABC123`. That link is only useful on the same computer. Once the app is deployed to GitHub Pages or another public host, the same feature produces a shareable public link.

No Firestore rule changes are required for this feature.
