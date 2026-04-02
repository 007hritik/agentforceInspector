# Privacy Policy — Agentforce Inspector

**Last updated:** April 2, 2026

## Overview

Agentforce Inspector is a Chrome extension that inspects Agentforce conversations, LLM interactions, and event logs on Salesforce orgs. This policy describes how the extension handles data.

## Data Collection

The extension accesses the following data solely to provide its functionality:

- **Salesforce session cookie (sid):** Read from `*.salesforce.com` and `*.force.com` domains to authenticate API calls to your Salesforce org.
- **Salesforce REST API responses:** Conversation metadata, event logs, and LLM interaction data are fetched from your Salesforce org and displayed in the extension UI.
- **User preferences:** Display settings (timezone, theme) are stored locally in Chrome storage.

## Data Usage

All data is used exclusively to display Agentforce session details within the extension. Data is processed entirely within your browser.

## Data Sharing

**No data is shared with, sold to, or transferred to any third party.** All API calls go directly from your browser to your own Salesforce org. There are no analytics, tracking, or telemetry services.

## Data Storage

- Salesforce session data is held in memory only for the duration of use and is not persisted.
- User preferences are stored locally in Chrome's `storage` API and never leave the browser.

## Remote Code

The extension does not load or execute any remotely hosted code. All scripts are bundled locally within the extension package.

## Contact

If you have questions about this privacy policy, please open an issue at:
https://github.com/007hritik/agentforceInspector/issues
