# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

A private group of at most 10 friends who bond over cats, whether their own pets or strays they have found. They currently share cat photos in a Telegram group chat, where the photos get buried under text messages. (Inferred, not confirmed: they will mostly open it on their phones, in short casual visits.)

Job: look at friends' cats, scroll through photos and react, without having to read or write messages.

## Product Purpose

A small, private photo-sharing space for the group's cats. Success is that a member can open it and just look at cats: scroll a clean feed, tap a reaction, and leave, never having to think of what to say. Root motivation (from the Five Whys): "I don't want to have to think of what to say, I just want to look at cats."

## Positioning

Unlike the group chat it replaces, it has no text conversation at all: photos come first and reactions are one tap. Unlike public photo apps, it is closed to a fixed group of 10 behind an invite code.

## Operating Context

- Members join with a shared invite code; registration closes at 10 members.
- Each post is 1 to 5 photos of one cat, cropped to a uniform 1080×1080 square, tagged as a pet or a stray.
- Reactions are one emoji per person per photo: ❤️ 😻 😹 🐾 😿. There are deliberately no comments.
- Each cat has its own page. Feed and Cats views can be filtered by pet / stray and by friend.
- "Cat of the week" pins the most-reacted post from the last 7 days.

## Capabilities and Constraints

- Stack: Hono (TypeScript) on Cloudflare Workers, D1 (SQLite), R2 photo storage, a single static HTML/CSS/JS page. Deployment to Cloudflare is a stretch goal.
- No build step and no front-end framework today; keep it a single static page unless a reason appears.
- Terminology: "cat" (a named pet or stray), "post" (one or more photos of a cat), "Cat Club" (the app's name).
- Undecided: logo or wordmark, real cat photos (none exist yet; development used generated emoji images).

## Brand Commitments

Name: Cat Club. No other binding visual or voice constraints have been given.

## Evidence on Hand

No real member photos yet, no testimonials, no metrics. Do not invent any.

## Product Principles

1. Looking beats writing: never ask a member to compose text to take part.
2. The cat photo is the content; the interface recedes around it.
3. Small and private: ten friends, not an audience. Nothing should feel like a public social network.
4. One tap for the common action: browsing and reacting must stay effortless.
