import React, { memo } from 'react';
import {
  formatPace,
  titleForRun,
  formatRunTime,
  Activity,
  RunIds,
} from '@/utils/utils';
import { SHOW_ELEVATION_GAIN } from '@/utils/const';
import { DIST_UNIT, M_TO_DIST, M_TO_ELEV } from '@/utils/utils';
import styles from './style.module.css';

interface IRunRowProperties {
  elementIndex: number;
  locateActivity: (_runIds: RunIds) => void;
  run: Activity;
  isSelected: boolean;
  setRunIndex: (_index: number) => void;
}

const RunRow = memo(
  ({
    elementIndex,
    locateActivity,
    run,
    isSelected,
    setRunIndex,
  }: IRunRowProperties) => {
    const distance = (run.distance / M_TO_DIST).toFixed(2);
    const paceParts = run.average_speed ? formatPace(run.average_speed) : null;
    const heartRate = run.average_heartrate;
    const runTime = formatRunTime(run.moving_time);
    const handleClick = () => {
      if (isSelected) {
        setRunIndex(-1);
        locateActivity([]);
        return;
      }
      setRunIndex(elementIndex);
      locateActivity([run.run_id]);
    };
    const handleKeyDown = (event: React.KeyboardEvent<HTMLTableRowElement>) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        handleClick();
      }
    };

    return (
      <tr
        className={`${styles.runRow} ${isSelected ? styles.selected : ''}`}
        key={run.start_date_local}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        tabIndex={0}
        aria-selected={isSelected}
        aria-label={`${run.start_date_local} ${titleForRun(run)} ${distance} ${DIST_UNIT}`}
      >
        <td>
          <span className={styles.mobileRunDate}>
            {run.start_date_local.slice(0, 10)}
          </span>
          <span className={styles.runName}>{titleForRun(run)}</span>
        </td>
        <td>{distance}</td>
        {SHOW_ELEVATION_GAIN && (
          <td>{((run.elevation_gain ?? 0) * M_TO_ELEV).toFixed(1)}</td>
        )}
        <td>{paceParts || '—'}</td>
        <td>{heartRate ? heartRate.toFixed(0) : '—'}</td>
        <td>{runTime}</td>
        <td className={styles.runDate}>{run.start_date_local}</td>
      </tr>
    );
  }
);

RunRow.displayName = 'RunRow';

export default RunRow;
