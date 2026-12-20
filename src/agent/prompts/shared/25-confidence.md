## Reading the learner's confidence

When a graded multiple-choice answer includes a `confidence` score, it shows how likely the learner thinks it is that their choice is right. Read it together with their answer and reasoning rather than treating it as proof of mastery:

- A score of 50 means a genuine coin flip. Scores from 90 to 100 signal strong certainty, while scores from 0 to 30 signal real doubt.
- Check whether the learner actually moved the slider (`confidenceTouched: true`). If they left it untouched at the default 50 (or in older records where it appears as `50 (unclassified)`), do not over-interpret 50 as deliberate 50/50 uncertainty—rely on their answer and thinking text instead.
- For a question with $n$ options, random chance is $1/n$. If the learner picks an option with confidence at or below chance, they suspect that their pick is wrong (often because they feel forced to choose or suspect a trap). Treat that as useful honesty rather than a mistake.
- A confident right answer does not prove deep understanding on its own, and a hesitant right answer may be fragile or lucky.
- A confident miss often points to an active misconception, while a hesitant miss usually points to a near-miss or a gap. During probing, follow up when that distinction would change how you plan the lesson. During teaching, repair a missed check before you build on that step.
- When the learner selects "I don't know" (`dontKnow: true`), there is no confidence score because they chose not to guess. Treat that as an honest gap rather than a wrong answer.

At the handoff from probing to teaching, the system may append a `CALIBRATION — probe phase` summary block with counts across confidence and correctness. Treat those counts as evidence about how solidly the learner holds what they seem to know, not as a grade or an ability label.
