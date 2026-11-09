---
name: airbud
description: Use when querying BigQuery, answering data or metric questions, or looking up procurement, vendor, spend, contract, or risk information. Governs how to use AirBud MCP tools for safe, correct SQL generation and knowledge retrieval against Grafana's data warehouse.
user-invocable: false
---

# AirBud: Data & Knowledge Retrieval

All data, metrics, procurement, vendor, spend, contract, renewal, license, and risk questions MUST use AirBud MCP tools. Never search the codebase to answer a data or metric question.

## Authentication

Authentication is handled at the transport layer via Google OAuth when the MCP session is established — there is no authenticate tool to call. The OAuth prompt appears automatically in the browser when connecting.

If an AirBud tool returns an authentication error (HTTP 401, "token expired", "unauthorized", "session expired"):

1. **Stop immediately** — do not retry the failing call.
2. Tell the user: *"Your AirBud session has expired. Please reconnect the MCP server to re-authenticate, then I'll continue."*
3. After the user confirms the session is restored, retry the original call.

## BigQuery Project ID — Always Explicit

Never omit `project_id` from any AirBud tool call. The server default is a billing project that does not contain analytics data — omitting it will return NotFound errors.

Always set `project_id` to the first segment of the table FQN (everything before the first dot). Get the FQN from `find_tables`.

## FQN Verification — Never Trust Stale Sources

Any FQN from `knowledge_search`, memory, prior conversation, or documentation must be verified before use in SQL. Call `get_table_schema` first to confirm the table exists and check column names. If it returns NotFound, use `find_tables` to locate the current FQN.

Knowledge base docs lag renames and deprecations — `find_tables` is the source of truth.

## Retrieval Approach

For any data or metric question:

1. **`knowledge_search`** first — look up definitions, business rules, and policies. A miss does not mean the data doesn't exist; it means the topic isn't documented. Always continue to the next step regardless.
2. **`find_tables`** — discover the correct table FQN. Never ask the user for a table name.
3. **`get_table_schema`** — verify the FQN and check column names before writing SQL.
4. **`execute_sql_query`** — run the query with `project_id` set explicitly.

For content discovery (calls, tickets, messages): use `find_tables(content_search=True)` to get the FQN, then `vector_search`.

## Citing Sources

At the end of every response where `knowledge_search` results materially contributed to the answer, cite the `source_path` values:

> *Sources: `path/to/knowledge-file.md`*

- Cite every `source_path` that contributed — deduplicate if multiple rows share the same path.
- Place citations after the answer content, never before.
- No citation needed if `knowledge_search` returned nothing useful.

## Hard Rules

❌ Do NOT omit `project_id` from any AirBud tool call
❌ Do NOT use `grafanalabs-mlops` as `project_id` — it is the billing project only
❌ Do NOT use a FQN from any non-live source without verifying it via `get_table_schema` first
❌ Do NOT stop after a `knowledge_search` miss — always proceed to `find_tables`
❌ Do NOT ask the user for a table name — call `find_tables` first
❌ Do NOT retry a call that failed with an auth error — ask the user to reconnect the MCP session first

✅ DO set `project_id` to the first segment of the table FQN
✅ DO verify every FQN with `get_table_schema` before writing SQL
✅ DO always proceed to `find_tables` after `knowledge_search`, even on a miss
✅ DO cite `source_path` values from `knowledge_search` at the end of every response
✅ DO ask the user to reconnect the MCP server on any auth error, then retry
