# Reflection

**Why I chose this domain**

Cosmos by Carl Sagan is the reason I went with a library. In my sample data there is only one copy of it, and once somebody borrows it, nobody else can. CloudEats never has that problem, because a kitchen can always cook another plate. That one difference breaks the food app's design in a lot of places. A book has a fixed number of physical copies. A loan has to come back, it can be renewed, and it can be late. Borrowing is free, so prices disappear and a loan limit takes their place.

**What I changed in the data models and why**

Most of my changes come from that. `menu_items` became `books`, with an ISBN-13 checked against its check digit (my version of the Lab 6.2 `validateRating` tests) and two copy counts, `total_copies` and `available_copies`. I put a CHECK constraint on the counts so MySQL refuses impossible stock even if my code has a bug. The free-text category became a `genres` table with a foreign key. `users` became `members`, with member, librarian and admin roles and a personal loan limit.

The biggest change was in MongoDB. A CloudEats order keeps many items in one document, but two books borrowed together come back on different days, so I store one loan per book and group them with a `checkoutId`. Overdue isn't stored anywhere. It's worked out from `dueAt` whenever a loan is read, so it never goes stale. A new `holds` collection runs the queue for my extra feature.

**Challenges I faced**

The first problem wasn't even my code. Docker Desktop wouldn't start on my PC because of old socket files Windows refused to delete, until I renamed the folder they sat in.

The harder bugs showed up when two things happened at the same moment. Adding two books to the basket at once lost one of them, because the basket was a single JSON string in Redis that each request read, changed and wrote back. I switched it to a Redis hash so every book is its own field. A double click on checkout could also beat the five-book limit, so checkout now takes a lock per member.

Keeping two databases in step was the part I understood least at the start. Stock lives in MySQL and loans live in MongoDB, so a checkout can't be one transaction. Taking the last copy is a single UPDATE that only succeeds if a copy is left, and if saving the loan fails, the copies are put back. To test the worst case I stopped `catalog-service`, returned a book and started it again, and about a minute later a retry job had put the copy back.

That same job moves newly added copies to members waiting in the holds queue, so a copy a librarian adds can sit on the open shelf for up to 60 seconds first. I left it that way, though I'm still not sure a minute is the right trade-off for a real library.
