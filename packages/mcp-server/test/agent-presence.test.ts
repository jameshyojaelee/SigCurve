import { describe, expect, it } from 'vitest';
import {
  formatMcpClientDisplayName,
  SigCurveMcpEngine,
  type WsBridgeBroadcaster,
  type WsBridgeMessage,
} from '../src/index.js';

describe('MCP Agent Presence & Client Identification', () => {
  it('maps known MCP clientInfo names to clean user-facing labels', () => {
    expect(formatMcpClientDisplayName('claude-ai')).toBe('Claude Desktop');
    expect(formatMcpClientDisplayName('claude-desktop')).toBe('Claude Desktop');
    expect(formatMcpClientDisplayName('claude-code')).toBe('Claude Code');
    expect(formatMcpClientDisplayName('cursor')).toBe('Cursor');
    expect(formatMcpClientDisplayName('codex-cli')).toBe('Codex CLI');
    expect(formatMcpClientDisplayName('antigravity')).toBe('Antigravity');
    expect(formatMcpClientDisplayName('my-custom-agent')).toBe('My Custom Agent');
  });

  it('broadcasts agent_presence on initialize, tags agent_activity with clientDisplayName, and emits disconnect', async () => {
    const messages: WsBridgeMessage[] = [];
    const wsBridge: WsBridgeBroadcaster = {
      broadcast(msg) {
        messages.push(msg);
        return 1;
      },
    };
    const engine = new SigCurveMcpEngine({ wsBridge });

    const initResp = await engine.handleRequestAsync({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        clientInfo: { name: 'claude-ai', version: '0.9.1' },
      },
    });
    expect(initResp?.error).toBeUndefined();
    expect(engine.getConnectedClient()?.displayName).toBe('Claude Desktop');

    const connectedPresence = messages.find((m) => m.type === 'agent_presence');
    expect(connectedPresence).toBeDefined();
    expect(connectedPresence?.payload).toMatchObject({
      clientName: 'claude-ai',
      displayName: 'Claude Desktop',
      clientVersion: '0.9.1',
      state: 'connected',
    });

    await engine.handleRequestAsync({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'list_workspace', arguments: {} },
    });

    const activity = messages.find((m) => m.type === 'agent_activity');
    if (activity) {
      expect(activity.payload).toMatchObject({
        clientName: 'claude-ai',
        clientDisplayName: 'Claude Desktop',
      });
    }

    engine.disconnectClient();
    const disconnectPresence = [...messages]
      .reverse()
      .find((m) => m.type === 'agent_presence');
    expect(disconnectPresence?.payload).toMatchObject({
      displayName: 'Claude Desktop',
      state: 'disconnected',
    });
    expect(engine.getConnectedClient()).toBeNull();
  });
});
