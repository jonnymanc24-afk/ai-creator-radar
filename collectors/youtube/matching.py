"""Decide whether a video is really about a story.

YouTube search pads its results with loosely related videos. Counting them all
would hide every gap, so a video only counts if its own words match the query.
"""
import math
import re

FILLER = set("""a an the and or of to in on for with from by is are was be it its this that how what why
new now just ai news update release released launch launched announce announced announcement introducing
video tutorial review explained vs using use get model tool app feature 2025 2026 2027""".split())
# Names shared by many stories: they set the topic but do not identify the story.
BRANDS = set("""claude anthropic openai chatgpt gpt google gemini deepmind meta llama xai grok microsoft copilot
cursor code codex agent nvidia apple amazon deepseek qwen alibaba mistral perplexity""".split())


def terms(text):
    text = re.sub(r"(?<=[^\W\d_])(?=\d)", " ", text.lower())      # gpt5 -> gpt 5
    out = []
    for word in re.findall(r"\d+(?:\.\d+)+|[^\W_]+", text):
        if len(word) == 1 and not word.isdigit():
            continue
        if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
            word = word[:-1]
        out.append(word)
    return list(dict.fromkeys(out))


FILLER = FILLER | {t for w in FILLER for t in terms(w)}


def _matches_one(query, title, text):
    query = re.sub(r"(?:^|\s)-\S+", " ", query)                   # drop -excluded words
    wanted = [t for t in terms(query) if t not in FILLER] or terms(query)
    if not wanted:
        return False
    numbers = {t for t in wanted if t[0].isdigit()}
    brands = {t for t in wanted if t in BRANDS}
    specific = set(wanted) - numbers - brands
    title_terms, all_terms = set(terms(title)), set(terms(title + " " + text))
    # The title has to name the thing itself and, if the query has one, its brand or
    # version. "Luna" alone also finds the moon, and "Claude" alone finds everything.
    if not (numbers | brands) <= all_terms:
        return False
    if any(group and not title_terms & group for group in (specific, numbers | brands)):
        return False
    return len(specific & all_terms) >= math.ceil(0.6 * len(specific))


def is_about(query, title, description):
    # Long descriptions end in link lists and hashtags, so only the start counts.
    return any(_matches_one(q, title, (description or "")[:500]) for q in query.split("|"))


def query_from_title(title):
    """Fallback when a story has no youtube_queries: its most telling words."""
    return " ".join([t for t in terms(title) if t not in FILLER][:5]) or title
