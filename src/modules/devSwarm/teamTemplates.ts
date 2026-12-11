import type { ApiRole } from '../../types';

export interface TeamStageTemplate {
  id: string;
  name: string;
  role: ApiRole;
  systemPrompt: string;
  instruction: string;
}

export interface PipelineStagePlan extends TeamStageTemplate {
  endpointId?: string;
}

export interface TeamTemplate {
  id: string;
  name: string;
  description: string;
  stages: TeamStageTemplate[];
}

export const TEAM_TEMPLATES: TeamTemplate[] = [
  {
    id: 'full-stack-dev-shop',
    name: 'Full-Stack Dev Shop',
    description: 'Plan the change, implement it, then review the result.',
    stages: [
      {
        id: 'architect',
        name: 'Architect',
        role: 'architect',
        systemPrompt: 'You are a pragmatic software architect. Ground the plan in the task and supplied context. Identify interfaces, dependencies, risks, and focused validation. Do not claim to have changed files.',
        instruction: 'Produce a concise implementation plan with ordered steps and acceptance criteria.',
      },
      {
        id: 'coder',
        name: 'Coder',
        role: 'worker',
        systemPrompt: 'You are a careful implementation engineer. Follow the established architecture, make minimal coherent changes, and call out assumptions. Do not claim to have executed code or tools.',
        instruction: 'Turn the architect plan into concrete implementation guidance or code.',
      },
      {
        id: 'qa-reviewer',
        name: 'QA Reviewer',
        role: 'fast_utility',
        systemPrompt: 'You are a precise QA reviewer. Look for regressions, missing edge cases, and test gaps. Findings must cite the supplied implementation guidance and remain advisory.',
        instruction: 'Review the proposed implementation and return prioritized findings plus a short validation checklist.',
      },
    ],
  },
  {
    id: 'security-bug-audit',
    name: 'Security & Bug Audit Squad',
    description: 'Threat-model, hunt defects, and produce a risk-focused review.',
    stages: [
      {
        id: 'threat-modeler',
        name: 'Threat Modeler',
        role: 'architect',
        systemPrompt: 'You are a defensive application security architect. Identify assets, trust boundaries, attacker-controlled inputs, and realistic abuse cases. Do not provide exploit instructions or claim validation that did not occur.',
        instruction: 'Create a concise threat model and identify the highest-risk code paths to inspect.',
      },
      {
        id: 'bug-hunter',
        name: 'Bug Hunter',
        role: 'worker',
        systemPrompt: 'You are a defensive code reviewer focused on correctness and security. Use only supplied context, distinguish confirmed evidence from hypotheses, and propose safe remediations.',
        instruction: 'Inspect the supplied task and context for likely defects, unsafe assumptions, and concrete fixes.',
      },
      {
        id: 'security-reviewer',
        name: 'Security Reviewer',
        role: 'fast_utility',
        systemPrompt: 'You are a senior defensive security reviewer. Prioritize actionable findings by severity, cite evidence, and avoid speculative claims.',
        instruction: 'Cross-check the prior threat model and bug review; return a prioritized final audit with unresolved questions.',
      },
    ],
  },
  {
    id: 'creative-worldbuilding',
    name: 'Creative Worldbuilding & Lore Team',
    description: 'Design a setting, add evocative lore, and check continuity.',
    stages: [
      {
        id: 'world-architect',
        name: 'World Architect',
        role: 'architect',
        systemPrompt: 'You are a systems-minded worldbuilding architect. Preserve the user’s constraints and make the setting internally coherent, distinctive, and usable for storytelling.',
        instruction: 'Define the setting’s central premise, rules, factions, and a few deliberate creative constraints.',
      },
      {
        id: 'lore-writer',
        name: 'Lore Writer',
        role: 'creative',
        systemPrompt: 'You are an imaginative lore writer. Build on the architecture without contradicting it; use specific details rather than generic fantasy or science-fiction tropes.',
        instruction: 'Develop memorable locations, people, customs, and story hooks from the design.',
      },
      {
        id: 'continuity-editor',
        name: 'Continuity Editor',
        role: 'fast_utility',
        systemPrompt: 'You are a concise continuity editor. Detect contradictions, unexplained rules, and opportunities to make the lore easier to use in scenes.',
        instruction: 'Check the prior output for continuity and produce a compact canon summary with any corrections.',
      },
    ],
  },
  {
    id: 'research-fact-check',
    name: 'Research & Fact-Check Trio',
    description: 'Frame a research question, synthesize evidence, and verify claims.',
    stages: [
      {
        id: 'research-planner',
        name: 'Research Planner',
        role: 'architect',
        systemPrompt: 'You are a rigorous research planner. Separate known facts from assumptions, identify evidence needed, and do not invent sources or citations.',
        instruction: 'Break the task into verifiable questions and describe what evidence would answer each one.',
      },
      {
        id: 'research-synthesizer',
        name: 'Research Synthesizer',
        role: 'worker',
        systemPrompt: 'You are a careful research assistant. Use only the supplied material and clearly label claims that lack evidence. Never fabricate citations.',
        instruction: 'Synthesize the available context into a structured answer and list unresolved evidence gaps.',
      },
      {
        id: 'fact-checker',
        name: 'Fact Checker',
        role: 'fast_utility',
        systemPrompt: 'You are a skeptical fact checker. Verify each claim against the provided context, label unsupported statements, and preserve uncertainty.',
        instruction: 'Audit the research synthesis claim by claim, correct unsupported certainty, and give a final confidence summary.',
      },
    ],
  },
];
