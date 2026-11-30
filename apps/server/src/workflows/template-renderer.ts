import type { Task, TriggerConfig } from '@brain-hub/protocol';

const PRIORITY_LABELS: Record<Task['priority'], string> = {
  low: '低',
  medium: '中',
  high: '高',
  urgent: '紧急'
};

export function renderTaskTemplate(template: string, task: Task): string {
  const vars: Record<string, string> = {
    'task.id': task.id,
    'task.title': task.title,
    'task.description': task.description,
    'task.priority': PRIORITY_LABELS[task.priority],
    'task.completedAt': task.completedAt ?? new Date().toISOString()
  };

  return template.replace(/\{\{\s*(task\.[a-zA-Z]+)\s*\}\}/g, (_match, key: string) => {
    return vars[key] ?? '';
  });
}

export function resolveTriggerConfig(config: TriggerConfig, task: Task): TriggerConfig {
  switch (config.kind) {
    case 'notify_feishu':
      return {
        ...config,
        messageTemplate: renderTaskTemplate(config.messageTemplate, task)
      };
    case 'run_ai_agent':
      return {
        ...config,
        promptTemplate: renderTaskTemplate(config.promptTemplate, task)
      };
    case 'create_followup_task':
      return {
        ...config,
        titleTemplate: renderTaskTemplate(config.titleTemplate, task),
        descriptionTemplate: config.descriptionTemplate
          ? renderTaskTemplate(config.descriptionTemplate, task)
          : undefined
      };
    case 'webhook':
      return { ...config };
  }
}
