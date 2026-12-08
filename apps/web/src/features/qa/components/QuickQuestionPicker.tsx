import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { QuickQuestions } from '@reviewlens/shared';
import { useApi } from '../../../lib/api-context';
import { loadQuickQuestions } from '../api';

interface Props {
  visible: boolean;
  disabled: boolean;
  selected: readonly string[];
  onSelect: (questions: string[]) => void;
}

export function QuickQuestionPicker({ visible, disabled, selected, onSelect }: Props) {
  const client = useApi();
  const [list, setList] = useState<QuickQuestions | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void loadQuickQuestions(client).then(
      (saved) => {
        if (active) setList(saved);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [client]);

  if (!visible) return null;
  if (failed)
    return (
      <p className="field-hint">
        Quick questions could not be loaded. You can still type a question.
      </p>
    );
  if (!list) return null;
  if (!list.isSetUp)
    return (
      <p className="field-hint">
        <Link to="/quick-questions">Set up quick questions</Link> to ask your saved questions here.
      </p>
    );
  const editLink = <Link to="/quick-questions">Edit quick questions</Link>;
  if (!list.questions.length) return <p className="field-hint">{editLink}</p>;

  return (
    <div className="quick-question-picker" role="group" aria-label="Quick questions">
      <p className="field-hint">Quick questions · Select one or more, then ask. {editLink}</p>
      {list.questions.map((question) => {
        const pressed = selected.includes(question);
        return (
          <button
            key={question}
            type="button"
            className={pressed ? 'button button-primary' : 'button'}
            aria-pressed={pressed}
            disabled={disabled}
            onClick={() =>
              onSelect(
                list.questions.filter((item) =>
                  item === question ? !pressed : selected.includes(item),
                ),
              )
            }
          >
            {pressed && <span aria-hidden="true">✓ </span>}
            {question}
          </button>
        );
      })}
    </div>
  );
}
