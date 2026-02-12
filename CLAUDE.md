# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Antigravity is a configuration directory for integrating with a local Obsidian instance via the Model Context Protocol (MCP). It contains MCP server configuration that connects to Obsidian's local REST API using the `obsidian-mcp-server` npm package.

## Key Files

- `obsidian_mcp_config.json` — MCP server config; runs `npx -y obsidian-mcp-server` pointing at a local Obsidian instance on `http://127.0.0.1:27123`

## Notes

- The config contains a plaintext API key. Do not commit this to a public repository without first moving secrets to environment variables or a `.env` file.
