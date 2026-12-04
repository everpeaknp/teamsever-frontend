"use client";

import React, { useState, useEffect, useRef } from "react";
import { GanttTask, WorkspaceMember, ColorByMode } from "./types";
import {
  formatDate,
  addDays,
  dateDiffInDays,
  getTodayString,
  isWeekend,
  getVisibleTasks,
  GANTT_ROW_HEIGHT,
  GANTT_ADD_LINK_ROW_HEIGHT,
  GANTT_BOTTOM_LINK_ROW_HEIGHT,
} from "./ganttUtils";
import { getTaskDisplayColor, getTextColor, getProgressColor, isCompletedStatus, isOnHoldStatus } from "./colorThemes";

interface GanttTimelineProps {
  tasks: GanttTask[];
  members: WorkspaceMember[];
  zoomLevel: "days" | "weeks" | "months";
  customDayWidth?: number | null;
  onTaskUpdate: (taskId: string, updates: Partial<GanttTask>) => void;
  scrollContainerRef: React.RefObject<HTMLDivElement>;
  isReadOnly?: boolean;
  colorTheme: string;
  colorByMode: ColorByMode;
}

export const GanttTimeline: React.FC<GanttTimelineProps> = ({
  tasks,
  members,
  zoomLevel,
  customDayWidth = null,
  onTaskUpdate,
  scrollContainerRef,
  isReadOnly = false,
  colorTheme,
  colorByMode,
}) => {
  const timelineRef = useRef<HTMLDivElement>(null);
  const [dragState, setDragState] = useState<{
    taskId: string;
    type: "move" | "resize-left" | "resize-right";
    startX: number;
    startDate: string;
    endDate: string;
    originalStartDate: string;
    originalEndDate: string;
    currentStartDate: string;
    currentEndDate: string;
  } | null>(null);
  
  // Animation refs for pill stretch
  const dragBarRef = useRef<HTMLDivElement | null>(null);
  
  // MEASUREMENT: Render counter
  const renderCountRef = useRef(0);
  const lastRenderTimeRef = useRef(performance.now());
  const dragStartTimeRef = useRef(0);
  const pointermoveCountRef = useRef(0);
  const lastSecondStartRef = useRef(0);
  
  renderCountRef.current++;
  if (dragState) {
    const now = performance.now();
    const elapsed = now - dragStartTimeRef.current;
    const elapsedSec = Math.floor(elapsed / 1000);
    console.log(`[MEASURE-RENDER] GanttTimeline render #${renderCountRef.current} during drag (${elapsedSec}s since drag start)`);
  }
  
  const [dependencyDrag, setDependencyDrag] = useState<{
    fromTaskId: string;
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
  } | null>(null);
  const [selectedArrow, setSelectedArrow] = useState<string | null>(null);
  const autoScrollRef = useRef<number | null>(null);

  // Calculate date range
  const { minDate, maxDate, dateRange } = React.useMemo(() => {
    const today = getTodayString();
    if (tasks.length === 0) {
      return {
        minDate: addDays(today, -7),
        maxDate: addDays(today, 30),
        dateRange: [] as string[],
      };
    }

    // Helper to validate date strings
    const isValidDate = (dateStr: string | undefined | null): boolean => {
      if (!dateStr || typeof dateStr !== 'string') return false;
      const parts = dateStr.split('-');
      if (parts.length !== 3) return false;
      const date = new Date(Date.UTC(+parts[0], +parts[1] - 1, +parts[2]));
      return !isNaN(date.getTime());
    };

    // Find valid date range from tasks
    let min: string | null = null;
    let max: string | null = null;

    tasks.forEach((task) => {
      if (isValidDate(task.startDate) && isValidDate(task.endDate)) {
        if (!min || task.startDate < min) min = task.startDate;
        if (!max || task.endDate > max) max = task.endDate;
      }
    });

    // Fallback to today if no valid dates found
    if (!min || !max) {
      return {
        minDate: addDays(today, -7),
        maxDate: addDays(today, 30),
        dateRange: [] as string[],
      };
    }

    // Add padding
    min = addDays(min, -7);
    max = addDays(max, 30);

    // Cap the range to 10 years (3650 days) to prevent freezing
    const minParts = min.split('-');
    const maxParts = max.split('-');
    const minDate = new Date(Date.UTC(+minParts[0], +minParts[1] - 1, +minParts[2]));
    const maxDate = new Date(Date.UTC(+maxParts[0], +maxParts[1] - 1, +maxParts[2]));
    const daysDiff = Math.ceil((maxDate.getTime() - minDate.getTime()) / (1000 * 60 * 60 * 24));
    
    if (daysDiff > 3650) {
      const offendingTask = tasks.find(t => !isValidDate(t.startDate) || !isValidDate(t.endDate));
      console.warn('[GANTT-DEBUG] Date range exceeds 10 years:', {
        taskId: offendingTask?._id,
        startDate: offendingTask?.startDate,
        endDate: offendingTask?.endDate,
        calculatedDays: daysDiff
      });
      max = addDays(min, 3650);
    }

    // Generate date range
    const range: string[] = [];
    let current = min;
    let iterations = 0;
    const MAX_ITERATIONS = 3650;
    
    while (current <= max && iterations < MAX_ITERATIONS) {
      range.push(current);
      const next = addDays(current, 1);
      if (next === current) {
        console.error('[GANTT-DEBUG] addDays did not advance date, breaking loop:', current);
        break;
      }
      current = next;
      iterations++;
    }

    return { minDate: min, maxDate: max, dateRange: range };
  }, [tasks]);

  const dayWidth = customDayWidth || (zoomLevel === "days" ? 40 : zoomLevel === "weeks" ? 20 : 10);
  
  console.log('[GANTT-BUILD] timeline v2 - dayWidth:', dayWidth, 'zoom:', zoomLevel);
  
  // [GANTT-POS] Diagnostic: Log "Requirements gathering" bar position
  const reqTask = tasks.find(t => t.name.toLowerCase().includes('requirement'));
  if (reqTask) {
    console.log('[GANTT-POS] Requirements task raw fields:', {
      name: reqTask.name,
      startDate: reqTask.startDate,
      endDate: reqTask.endDate,
      duration: reqTask.duration,
      status: reqTask.status,
      progress: reqTask.progress
    });
  }

  // Track React renders during drag
  useEffect(() => {
    if (dragState) {
      console.log('[GANTT-RENDER] ⚠️ React re-render during drag - THIS SHOULD NOT HAPPEN');
    }
  });

  // Scroll to today on mount
  useEffect(() => {
    if (timelineRef.current) {
      const today = getTodayString();
      const todayIndex = dateRange.indexOf(today);
      if (todayIndex !== -1) {
        const scrollLeft = todayIndex * dayWidth - 200;
        timelineRef.current.scrollLeft = Math.max(0, scrollLeft);
      }
    }
  }, [dateRange, dayWidth]);

  // Keep vertical scroll in sync between the task table and the timeline panes
  useEffect(() => {
    const table = scrollContainerRef.current;
    const timeline = timelineRef.current;
    if (!table || !timeline) return;

    timeline.scrollTop = table.scrollTop;

    const syncFromTable = () => {
      if (timeline.scrollTop !== table.scrollTop) {
        timeline.scrollTop = table.scrollTop;
      }
    };
    const syncFromTimeline = () => {
      if (table.scrollTop !== timeline.scrollTop) {
        table.scrollTop = timeline.scrollTop;
      }
    };

    table.addEventListener("scroll", syncFromTable, { passive: true });
    timeline.addEventListener("scroll", syncFromTimeline, { passive: true });
    return () => {
      table.removeEventListener("scroll", syncFromTable);
      timeline.removeEventListener("scroll", syncFromTimeline);
    };
  }, [scrollContainerRef]);

  const visibleTasks = getVisibleTasks(tasks);

  // Mirror GanttTaskTable's row layout: each task row is GANTT_ROW_HEIGHT tall,
  // expanded parents get an extra "Add a task/milestone" link row, and the table
  // ends with a bottom link row (both only when not read-only). The timeline
  // renders matching spacers so every bar stays on its table row and both panes
  // share the same vertical scroll range.
  const { taskRowTops, contentHeight } = React.useMemo(() => {
    const tops: number[] = [];
    let y = 0;
    visibleTasks.forEach((task) => {
      tops.push(y);
      y += GANTT_ROW_HEIGHT;
      const hasChildren = tasks.some((t) => t.parentId === task._id);
      if (hasChildren && !task.isCollapsed && !isReadOnly) {
        y += GANTT_ADD_LINK_ROW_HEIGHT;
      }
    });
    return {
      taskRowTops: tops,
      contentHeight: y + (isReadOnly ? 0 : GANTT_BOTTOM_LINK_ROW_HEIGHT),
    };
  }, [visibleTasks, tasks, isReadOnly]);

  const getTaskPosition = (task: GanttTask) => {
    const rangeStart = dateRange[0];
    if (!rangeStart || dateRange.length === 0) {
      return { left: 0, width: dayWidth };
    }

    // Shared date-to-pixel mapping: day index = days since range start.
    // Invalid/missing dates degrade to a 1-day bar at the range start rather
    // than skipping the task or producing NaN.
    const indexFor = (dateStr: string | undefined | null): number => {
      if (!dateStr || typeof dateStr !== "string") return 0;
      const idx = dateDiffInDays(rangeStart, dateStr);
      return isNaN(idx) ? 0 : idx;
    };

    const startIdx = indexFor(task.startDate);
    // Never draw end before start: fall back to a minimum 1-day bar at startDate
    const effectiveEndDate = task.endDate < task.startDate ? task.startDate : task.endDate;
    const endIdx = Math.max(indexFor(effectiveEndDate), startIdx);

    // Clamp into the visible range so left/width are never negative or NaN
    const clampedStart = Math.min(Math.max(startIdx, 0), dateRange.length - 1);
    const clampedEnd = Math.min(Math.max(endIdx, clampedStart), dateRange.length - 1);

    const left = clampedStart * dayWidth;
    const width = Math.min(
      Math.max((clampedEnd - clampedStart + 1) * dayWidth, dayWidth),
      (dateRange.length - clampedStart) * dayWidth
    );

    return { left, width };
  };

  const isSummaryTask = (taskId: string) => {
    return tasks.some((t) => t.parentId === taskId);
  };

  const handlePointerDown = (
    e: React.PointerEvent,
    taskId: string,
    type: "move" | "resize-left" | "resize-right"
  ) => {
    console.log('[GANTT-DRAG] pointerdown fired:', { taskId, type, clientX: e.clientX, target: e.target });
    if (isReadOnly) return;
    e.preventDefault();
    e.stopPropagation();
    
    const task = tasks.find((t) => t._id === taskId);
    if (!task) return;

    // Capture pointer to maintain tracking
    (e.target as Element).setPointerCapture(e.pointerId);

    // Prevent text selection
    document.body.style.userSelect = 'none';

    // MEASUREMENT: Start drag timing
    dragStartTimeRef.current = performance.now();
    pointermoveCountRef.current = 0;
    lastSecondStartRef.current = dragStartTimeRef.current;
    console.log('[MEASURE] Drag started at', dragStartTimeRef.current);

    console.log('[GANTT-DRAG] Setting drag state, task dates:', { startDate: task.startDate, endDate: task.endDate });

    setDragState({
      taskId,
      type,
      startX: e.clientX,
      startDate: task.startDate,
      endDate: task.endDate,
      originalStartDate: task.startDate,
      originalEndDate: task.endDate,
      currentStartDate: task.startDate,
      currentEndDate: task.endDate,
    });
  };

  // Handle escape key to cancel drag
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dragState) {
        // Cancel drag and revert (no spring animation)
        setDragState(null);
        document.body.style.userSelect = '';
        if (autoScrollRef.current) {
          cancelAnimationFrame(autoScrollRef.current);
          autoScrollRef.current = null;
        }
      }
    };

    if (dragState) {
      window.addEventListener('keydown', handleKeyDown);
      return () => window.removeEventListener('keydown', handleKeyDown);
    }
  }, [dragState]);

  // Handle drag and auto-scroll
  useEffect(() => {
    if (!dragState) {
      return;
    }

    // Store current dates in a closure ref - NO React state updates during drag
    const currentDatesRef = {
      startDate: dragState.startDate,
      endDate: dragState.endDate,
    };

    const handlePointerMove = (e: PointerEvent) => {
      // MEASUREMENT: Track event timing
      const eventTimestamp = e.timeStamp;
      const handlerStartTime = performance.now();
      pointermoveCountRef.current++;
      
      // Log events per second
      const elapsedSinceLastSecond = handlerStartTime - lastSecondStartRef.current;
      if (elapsedSinceLastSecond >= 1000) {
        console.log(`[MEASURE-EVENTS] ${pointermoveCountRef.current} pointermove events in last second`);
        pointermoveCountRef.current = 0;
        lastSecondStartRef.current = handlerStartTime;
      }
      
      const deltaX = e.clientX - dragState.startX;
      const daysDelta = Math.round(deltaX / dayWidth);

      console.log('[GANTT-DRAG] pointermove:', { deltaX, dayWidth, daysDelta });

      let newStartDate = dragState.startDate;
      let newEndDate = dragState.endDate;

      if (dragState.type === "move") {
        newStartDate = addDays(dragState.startDate, daysDelta);
        newEndDate = addDays(dragState.endDate, daysDelta);
      } else if (dragState.type === "resize-left") {
        newStartDate = addDays(dragState.startDate, daysDelta);
        // Enforce minimum 1 day duration
        if (newStartDate >= dragState.endDate) {
          newStartDate = addDays(dragState.endDate, -1);
        }
      } else if (dragState.type === "resize-right") {
        newEndDate = addDays(dragState.endDate, daysDelta);
        // Enforce minimum 1 day duration
        if (newEndDate <= dragState.startDate) {
          newEndDate = addDays(dragState.startDate, 1);
        }
      }

      // Store in closure ref
      currentDatesRef.startDate = newStartDate;
      currentDatesRef.endDate = newEndDate;

      // Apply position directly to DOM via ref - NO React re-render
      if (dragBarRef.current) {
        const startIndex = dateRange.indexOf(newStartDate);
        const endIndex = dateRange.indexOf(newEndDate);
        
        if (startIndex !== -1 && endIndex !== -1) {
          const beforeStyleUpdate = performance.now();
          
          const leftPx = startIndex * dayWidth;
          const widthPx = (endIndex - startIndex + 1) * dayWidth;

          dragBarRef.current.style.left = `${leftPx}px`;
          dragBarRef.current.style.width = `${widthPx}px`;

          // Update label text directly
          const labelEl = dragBarRef.current.querySelector('.gantt-bar-label');
          if (labelEl) {
            const durationDays = dateDiffInDays(newStartDate, newEndDate) + 1;
            labelEl.textContent = `${durationDays}d`;
          }
          
          const afterStyleUpdate = performance.now();
          const lagMs = afterStyleUpdate - eventTimestamp;
          const workMs = afterStyleUpdate - handlerStartTime;
          
          // Log every 10th event to avoid console spam
          if (pointermoveCountRef.current % 10 === 0) {
            console.log(`[MEASURE-LAG] Event→Style lag: ${lagMs.toFixed(2)}ms, Handler work: ${workMs.toFixed(2)}ms`);
          }
        }
      }

      // Auto-scroll logic
      if (timelineRef.current) {
        const scrollContainer = timelineRef.current;
        const timelineRect = timelineRef.current.getBoundingClientRect();
        const pointerX = e.clientX - timelineRect.left;
        const scrollThreshold = 50;
        const scrollSpeed = 10;

        const startAutoScroll = () => {
          if (autoScrollRef.current) return;

          const scroll = () => {
            if (!timelineRef.current) return;

            if (pointerX < scrollThreshold) {
              scrollContainer.scrollLeft = Math.max(0, scrollContainer.scrollLeft - scrollSpeed);
            } else if (pointerX > timelineRect.width - scrollThreshold) {
              scrollContainer.scrollLeft += scrollSpeed;
            }

            autoScrollRef.current = requestAnimationFrame(scroll);
          };

          autoScrollRef.current = requestAnimationFrame(scroll);
        };

        if (pointerX < scrollThreshold || pointerX > timelineRect.width - scrollThreshold) {
          startAutoScroll();
        } else {
          if (autoScrollRef.current) {
            cancelAnimationFrame(autoScrollRef.current);
            autoScrollRef.current = null;
          }
        }
      }
    };

    const handlePointerUp = async () => {
      if (!dragState) return;

      // Stop auto-scroll
      if (autoScrollRef.current) {
        cancelAnimationFrame(autoScrollRef.current);
        autoScrollRef.current = null;
      }

      // Restore text selection
      document.body.style.userSelect = '';

      const { originalStartDate, originalEndDate } = dragState;
      const finalStartDate = currentDatesRef.startDate;
      const finalEndDate = currentDatesRef.endDate;

      // Check if dates actually changed
      if (finalStartDate === originalStartDate && finalEndDate === originalEndDate) {
        console.log('[GANTT-DRAG] pointerup: no change, canceling');
        setDragState(null);
        return;
      }

      console.log('[GANTT-DRAG] pointerup: saving dates:', { finalStartDate, finalEndDate });

      // Now update React state ONCE and save to backend
      try {
        await onTaskUpdate(dragState.taskId, {
          startDate: finalStartDate,
          endDate: finalEndDate,
          duration: dateDiffInDays(finalStartDate, finalEndDate) + 1,
        });
        console.log('[GANTT-DRAG] Save successful');
        setDragState(null);
      } catch (error) {
        console.log('[GANTT-DRAG] Save failed, reverting');
        // Revert on error
        onTaskUpdate(dragState.taskId, {
          startDate: originalStartDate,
          endDate: originalEndDate,
          duration: dateDiffInDays(originalStartDate, originalEndDate) + 1,
        });
        setDragState(null);
        // Error toast will be shown by the update handler
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      document.body.style.userSelect = '';
      if (autoScrollRef.current) {
        cancelAnimationFrame(autoScrollRef.current);
        autoScrollRef.current = null;
      }
    };
  }, [dragState, dayWidth, onTaskUpdate, scrollContainerRef, dateRange]);

  // Handle dependency drag
  useEffect(() => {
    if (!dependencyDrag) return;

    const handleMouseMove = (e: MouseEvent) => {
      setDependencyDrag((prev) =>
        prev ? { ...prev, currentX: e.clientX, currentY: e.clientY } : null
      );
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (!dependencyDrag || !timelineRef.current) {
        setDependencyDrag(null);
        return;
      }

      // Find which task the mouse is over
      const rect = timelineRef.current.getBoundingClientRect();
      const relativeY = e.clientY - rect.top + (timelineRef.current?.scrollTop || 0);
      // Account for non-task spacer rows (add-link rows) inserted by the table
      const taskIndex = visibleTasks.findIndex(
        (_, i) => relativeY >= taskRowTops[i] && relativeY < taskRowTops[i] + GANTT_ROW_HEIGHT
      );
      const targetTask = taskIndex === -1 ? undefined : visibleTasks[taskIndex];

      if (targetTask && targetTask._id !== dependencyDrag.fromTaskId) {
        const fromTask = tasks.find((t) => t._id === dependencyDrag.fromTaskId);
        if (fromTask) {
          // Check for circular dependency
          const wouldCreateCircular = (taskId: string, targetId: string): boolean => {
            if (taskId === targetId) return true;
            const task = tasks.find((t) => t._id === taskId);
            if (!task || !task.dependsOn) return false;
            return task.dependsOn.some((depId) => wouldCreateCircular(depId, targetId));
          };

          if (wouldCreateCircular(targetTask._id, dependencyDrag.fromTaskId)) {
            // Circular dependency detected - don't create
            setDependencyDrag(null);
            return;
          }

          // Add dependency
          const newDependsOn = Array.from(new Set([...(targetTask.dependsOn || []), dependencyDrag.fromTaskId]));
          onTaskUpdate(targetTask._id, { dependsOn: newDependsOn });
        }
      }

      setDependencyDrag(null);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [dependencyDrag, tasks, visibleTasks, onTaskUpdate, scrollContainerRef, taskRowTops]);

  const handleDependencyHandleMouseDown = (e: React.MouseEvent, taskId: string) => {
    if (isReadOnly) return;
    e.stopPropagation();
    e.preventDefault();
    setDependencyDrag({
      fromTaskId: taskId,
      startX: e.clientX,
      startY: e.clientY,
      currentX: e.clientX,
      currentY: e.clientY,
    });
  };

  const handleArrowClick = (fromTaskId: string, toTaskId: string) => {
    if (isReadOnly) return;
    setSelectedArrow(`${fromTaskId}-${toTaskId}`);
  };

  const handleDeleteDependency = () => {
    if (!selectedArrow || isReadOnly) return;
    const [fromTaskId, toTaskId] = selectedArrow.split("-");
    const task = tasks.find((t) => t._id === toTaskId);
    if (task) {
      const newDependsOn = (task.dependsOn || []).filter((id) => id !== fromTaskId);
      onTaskUpdate(toTaskId, { dependsOn: newDependsOn });
    }
    setSelectedArrow(null);
  };

  // Handle Delete key for selected arrow
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't delete if user is typing in an input or if read-only
      if (isReadOnly) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      
      if (e.key === "Delete" && selectedArrow) {
        handleDeleteDependency();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedArrow, isReadOnly]);

  // Group dates by month for header
  const monthGroups = React.useMemo(() => {
    const groups: { month: string; year: string; start: number; count: number }[] = [];
    let currentMonth = "";
    let currentYear = "";
    let start = 0;
    let count = 0;

    dateRange.forEach((date, index) => {
      const parts = date.split('-');
      const dateObj = new Date(Date.UTC(+parts[0], +parts[1] - 1, +parts[2]));
      const month = dateObj.toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
      const year = dateObj.getUTCFullYear().toString();
      const monthYear = `${month} ${year}`;

      if (monthYear !== currentMonth) {
        if (count > 0) {
          groups.push({ month: currentMonth.split(' ')[0], year: currentYear, start, count });
        }
        currentMonth = monthYear;
        currentYear = year;
        start = index;
        count = 1;
      } else {
        count++;
      }
    });

    if (count > 0) {
      groups.push({ month: currentMonth.split(' ')[0], year: currentYear, start, count });
    }

    return groups;
  }, [dateRange]);

  // Year groups for months zoom top row
  const yearGroups = React.useMemo(() => {
    if (zoomLevel !== 'months') return [];
    
    const groups: { year: string; start: number; count: number }[] = [];
    let currentYear = "";
    let start = 0;
    let count = 0;

    monthGroups.forEach((monthGroup, index) => {
      if (monthGroup.year !== currentYear) {
        if (count > 0) {
          groups.push({ year: currentYear, start, count });
        }
        currentYear = monthGroup.year;
        start = index;
        count = monthGroup.count;
      } else {
        count += monthGroup.count;
      }
    });

    if (count > 0) {
      groups.push({ year: currentYear, start, count });
    }

    return groups;
  }, [monthGroups, zoomLevel]);

  // Week groups for weeks zoom
  const weekGroups = React.useMemo(() => {
    if (zoomLevel !== 'weeks') return [];
    
    const groups: { label: string; start: number; count: number }[] = [];
    let weekStart = 0;
    
    dateRange.forEach((date, index) => {
      const parts = date.split('-');
      const dateObj = new Date(Date.UTC(+parts[0], +parts[1] - 1, +parts[2]));
      const dayOfWeek = dateObj.getUTCDay();
      
      // Start of week (Sunday) or first day
      if (dayOfWeek === 0 || index === 0) {
        if (index > 0) {
          const startDate = dateRange[weekStart];
          const startParts = startDate.split('-');
          const startObj = new Date(Date.UTC(+startParts[0], +startParts[1] - 1, +startParts[2]));
          const weekLabel = startObj.toLocaleDateString("en-US", { 
            month: "short", 
            day: "numeric",
            timeZone: "UTC" 
          });
          groups.push({ label: weekLabel, start: weekStart, count: index - weekStart });
        }
        weekStart = index;
      }
    });
    
    // Last week
    if (weekStart < dateRange.length) {
      const startDate = dateRange[weekStart];
      const startParts = startDate.split('-');
      const startObj = new Date(Date.UTC(+startParts[0], +startParts[1] - 1, +startParts[2]));
      const weekLabel = startObj.toLocaleDateString("en-US", { 
        month: "short", 
        day: "numeric",
        timeZone: "UTC" 
      });
      groups.push({ label: weekLabel, start: weekStart, count: dateRange.length - weekStart });
    }
    
    return groups;
  }, [dateRange, zoomLevel]);

  const todayIndex = dateRange.indexOf(getTodayString());
  
  // Determine if labels should be shown based on available width
  const showDayLabels = dayWidth >= 24; // Minimum width for day numbers
  const showWeekdayLabels = dayWidth >= 32; // Minimum width for weekday letters
  const showWeekLabels = dayWidth >= 16; // Minimum width for week labels

  return (
    <div ref={timelineRef} className="flex-1 overflow-auto bg-white dark:bg-gray-900 border-l border-gray-200 dark:border-gray-700">
      {/* Timeline Header */}
      <div className="sticky top-0 z-20 bg-white dark:bg-gray-900 border-b border-gray-200 dark:border-gray-700">
        {/* Top Row - Month/Year for days/weeks, Year for months */}
        {zoomLevel === 'months' ? (
          <div className="flex h-8 border-b border-gray-200 dark:border-gray-700">
            {yearGroups.map((group, idx) => (
              <div
                key={idx}
                className="flex items-center px-2 text-xs font-semibold text-gray-700 dark:text-gray-300 border-r border-gray-200 dark:border-gray-700"
                style={{ width: group.count * dayWidth, whiteSpace: 'nowrap' }}
              >
                {group.year}
              </div>
            ))}
          </div>
        ) : (
          <div className="flex h-8 border-b border-gray-200 dark:border-gray-700">
            {monthGroups.map((group, idx) => (
              <div
                key={idx}
                className="flex items-center justify-center text-xs font-semibold text-gray-700 dark:text-gray-300 border-r border-gray-200 dark:border-gray-700"
                style={{ width: group.count * dayWidth }}
              >
                {`${group.month} ${group.year}`}
              </div>
            ))}
          </div>
        )}

        {/* Second Row - Varies by zoom level */}
        {zoomLevel === 'days' && (
          <div className="flex h-10">
            {dateRange.map((date, index) => {
              const parts = date.split('-');
              const dateObj = new Date(Date.UTC(+parts[0], +parts[1] - 1, +parts[2]));
              const dayNum = dateObj.getUTCDate();
              const dayLetter = ["S", "M", "T", "W", "T", "F", "S"][dateObj.getUTCDay()];
              const weekend = isWeekend(date);

              return (
                <div
                  key={date}
                  className={`flex flex-col items-center justify-center text-xs border-r border-gray-200 dark:border-gray-700 ${
                    weekend ? "bg-gray-100/50 dark:bg-gray-800/30" : ""
                  }`}
                  style={{ width: dayWidth, minWidth: dayWidth }}
                >
                  {showDayLabels && <div className="font-semibold dark:text-gray-200">{dayNum}</div>}
                  {showWeekdayLabels && <div className="text-gray-500 dark:text-gray-400 text-[10px]">{dayLetter}</div>}
                </div>
              );
            })}
          </div>
        )}

        {zoomLevel === 'weeks' && (
          <div className="flex h-10">
            {weekGroups.map((group, idx) => (
              <div
                key={idx}
                className="flex items-center justify-center text-xs font-medium text-gray-600 dark:text-gray-400 border-r border-gray-200 dark:border-gray-700"
                style={{ width: group.count * dayWidth }}
              >
                {showWeekLabels && group.label}
              </div>
            ))}
          </div>
        )}

        {zoomLevel === 'months' && (
          <div className="flex h-10">
            {monthGroups.map((group, idx) => {
              const monthWidth = group.count * dayWidth;
              const showMonthLabel = monthWidth >= 30; // Minimum width to show month name
              const monthShort = group.month.substring(0, 3); // "Nov", "Dec", etc.
              
              return (
                <div
                  key={idx}
                  className="flex items-center justify-center text-xs font-medium text-gray-600 dark:text-gray-400 border-r border-gray-200 dark:border-gray-700"
                  style={{ width: monthWidth }}
                >
                  {showMonthLabel && monthShort}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Timeline Body */}
      <div className="relative" style={{ width: dateRange.length * dayWidth, height: contentHeight }}>
        {/* Weekend Columns Background */}
        {dateRange.map((date, index) => {
          const isWeekendDay = isWeekend(date);
          if (!isWeekendDay) return null;
          
          return (
            <div
              key={`weekend-${date}`}
              className="absolute top-0 bottom-0 bg-gray-100/50 dark:bg-gray-800/30 pointer-events-none"
              style={{
                left: index * dayWidth,
                width: dayWidth,
              }}
            />
          );
        })}
        
        {/* Today Line */}
        {todayIndex !== -1 && (
          <div
            className="absolute top-0 bottom-0 w-0.5 bg-red-500 z-10 pointer-events-none"
            style={{ left: todayIndex * dayWidth + dayWidth / 2 }}
          >
            <div className="absolute top-0 left-1/2 -translate-x-1/2 -translate-y-full mb-1 bg-red-500 text-white text-[10px] px-1 rounded whitespace-nowrap">
              Today
            </div>
          </div>
        )}

        {/* Dependency Arrows */}
        <svg
          className="absolute inset-0 pointer-events-none"
          style={{ width: dateRange.length * dayWidth, height: contentHeight }}
        >
          <defs>
            <marker
              id="arrowhead"
              markerWidth="10"
              markerHeight="10"
              refX="9"
              refY="3"
              orient="auto"
            >
              <polygon points="0 0, 10 3, 0 6" fill="#3b82f6" />
            </marker>
            <marker
              id="arrowhead-selected"
              markerWidth="10"
              markerHeight="10"
              refX="9"
              refY="3"
              orient="auto"
            >
              <polygon points="0 0, 10 3, 0 6" fill="#ef4444" />
            </marker>
          </defs>
          {visibleTasks.map((task, toIndex) => {
            const toPosition = getTaskPosition(task);
            if (!toPosition || !task.dependsOn) return null;

            return task.dependsOn.map((fromTaskId) => {
              const fromTask = visibleTasks.find((t) => t._id === fromTaskId);
              if (!fromTask) return null;

              const fromIndex = visibleTasks.indexOf(fromTask);
              const fromPosition = getTaskPosition(fromTask);
              if (!fromPosition) return null;

              const isSelected = selectedArrow === `${fromTaskId}-${task._id}`;

              // Draw arrow from end of fromTask to start of toTask
              const x1 = fromPosition.left + fromPosition.width;
              const y1 = taskRowTops[fromIndex] + GANTT_ROW_HEIGHT / 2;
              const x2 = toPosition.left;
              const y2 = taskRowTops[toIndex] + GANTT_ROW_HEIGHT / 2;

              const midX = (x1 + x2) / 2;

              return (
                <g key={`${fromTaskId}-${task._id}`}>
                  <path
                    d={`M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}`}
                    stroke={isSelected ? "#ef4444" : "#3b82f6"}
                    strokeWidth={isSelected ? "2" : "1.5"}
                    fill="none"
                    markerEnd={isSelected ? "url(#arrowhead-selected)" : "url(#arrowhead)"}
                    className="pointer-events-auto cursor-pointer"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleArrowClick(fromTaskId, task._id);
                    }}
                  />
                </g>
              );
            });
          })}
        </svg>

        {/* Active dependency drag line */}
        {dependencyDrag && (
          <svg
            className="absolute inset-0 pointer-events-none"
            style={{ width: "100%", height: "100%" }}
          >
            <line
              x1={dependencyDrag.startX - (timelineRef.current?.getBoundingClientRect().left || 0)}
              y1={dependencyDrag.startY - (timelineRef.current?.getBoundingClientRect().top || 0) + (scrollContainerRef.current?.scrollTop || 0)}
              x2={dependencyDrag.currentX - (timelineRef.current?.getBoundingClientRect().left || 0)}
              y2={dependencyDrag.currentY - (timelineRef.current?.getBoundingClientRect().top || 0) + (scrollContainerRef.current?.scrollTop || 0)}
              stroke="#3b82f6"
              strokeWidth="2"
              strokeDasharray="5,5"
            />
          </svg>
        )}

        {/* Delete dependency button */}
        {selectedArrow && !isReadOnly && (
          <div className="absolute top-2 right-2 z-30">
            <button
              onClick={handleDeleteDependency}
              className="bg-red-500 text-white px-2 py-1 rounded text-xs hover:bg-red-600 shadow-lg"
            >
              Delete Dependency (Del)
            </button>
          </div>
        )}

        {/* Active drag floating label */}
        {dragState && (() => {
          const task = tasks.find(t => t._id === dragState.taskId);
          if (!task) return null;
          
          const duration = dateDiffInDays(dragState.currentStartDate, dragState.currentEndDate) + 1;
          const startDateFormatted = formatDate(dragState.currentStartDate);
          const endDateFormatted = formatDate(dragState.currentEndDate);
          
          return (
            <div
              className="fixed z-50 bg-blue-600 text-white text-xs px-3 py-1.5 rounded shadow-lg pointer-events-none whitespace-nowrap"
              style={{
                left: '50%',
                top: '50%',
                transform: 'translate(-50%, -50%)'
              }}
            >
              {startDateFormatted} - {endDateFormatted} ({duration} day{duration !== 1 ? 's' : ''})
            </div>
          );
        })()}

        {/* Task Bars */}
        {visibleTasks.map((task, index) => {
          const position = getTaskPosition(task);
          if (!position) return null;

          const isSummary = isSummaryTask(task._id);

          return (
            <div
              key={task._id}
              className="absolute border-b border-gray-100 pointer-events-none"
              style={{
                top: taskRowTops[index],
                height: GANTT_ROW_HEIGHT,
                left: 0,
                right: 0,
              }}
            >
              <div className="relative h-full flex items-center">
                {isSummary ? (
                  // Summary bar
                  <div
                    className="absolute flex items-center"
                    style={{ left: position.left, width: position.width }}
                  >
                    <div className="h-2 bg-gray-400 rounded-full relative w-full">
                      <div className="absolute left-0 top-1/2 -translate-y-1/2 w-2 h-2 bg-gray-400 rotate-45"></div>
                      <div className="absolute right-0 top-1/2 -translate-y-1/2 w-2 h-2 bg-gray-400 rotate-45"></div>
                    </div>
                    <div className="absolute -top-4 left-0 text-xs text-gray-600 whitespace-nowrap">
                      {task.name} | {formatDate(task.startDate)} - {formatDate(task.endDate)}
                    </div>
                  </div>
                ) : task.isMilestone ? (
                  // Milestone diamond
                  <div
                    className={`absolute pointer-events-auto ${!isReadOnly ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'}`}
                    style={{ left: position.left }}
                    onPointerDown={(e) => !isReadOnly && handlePointerDown(e, task._id, "move")}
                  >
                    <div className="w-4 h-4 bg-yellow-500 border-2 border-yellow-600 rotate-45 relative">
                      <div className="absolute -top-6 left-1/2 -translate-x-1/2 text-xs whitespace-nowrap -rotate-45">
                        {task.name}
                      </div>
                    </div>
                  </div>
                ) : (
                  // Normal task bar
                  (() => {
                    const taskIndex = tasks.findIndex(t => t._id === task._id);
                    const barColor = getTaskDisplayColor(task, colorByMode, colorTheme, taskIndex, members);
                    const progressColor = getProgressColor(barColor);
                    const textColor = getTextColor(barColor);
                    const isCompleted = isCompletedStatus(task.status);
                    const isOnHold = isOnHoldStatus(task.status);
                    
                    const isDragging = dragState?.taskId === task._id;
                    const isGhost = isDragging;
                    
                    // Calculate visual position for dragging task
                    let visualLeft = position.left;
                    let visualWidth = position.width;
                    
                    if (isDragging && dragState) {
                      const startIndex = dateRange.indexOf(dragState.currentStartDate);
                      const endIndex = dateRange.indexOf(dragState.currentEndDate);
                      if (startIndex !== -1 && endIndex !== -1) {
                        visualLeft = startIndex * dayWidth;
                        visualWidth = Math.max((endIndex - startIndex + 1) * dayWidth, dayWidth);
                      }
                    }
                    
                    return (
                      <>
                        {/* Ghost bar (original position) */}
                        {isDragging && (
                          <div
                            className="absolute opacity-30"
                            style={{ left: position.left, width: position.width }}
                          >
                            <div className="h-7 rounded relative overflow-hidden" style={{ backgroundColor: barColor, transition: 'background-color 0.2s ease' }}>
                              <div className="absolute inset-0 flex items-center px-2 text-xs font-medium truncate select-none" style={{ color: textColor }}>
                                {task.name}
                              </div>
                            </div>
                          </div>
                        )}
                        
                        {/* Actual bar (dragging or normal) */}
                        <div
                          ref={isDragging ? dragBarRef : null}
                          className={`absolute group pointer-events-auto ${!isReadOnly && !isDragging ? 'cursor-grab' : ''} ${!isReadOnly && isDragging ? 'cursor-grabbing' : ''}`}
                          style={{ 
                            left: visualLeft, 
                            width: visualWidth,
                            transition: isDragging ? 'none' : 'left 0.2s ease, width 0.2s ease',
                            touchAction: 'none',
                            willChange: isDragging ? 'transform' : 'auto'
                          }}
                          onPointerDown={(e) => !isReadOnly && handlePointerDown(e, task._id, "move")}
                        >
                          {/* Live drag label */}
                          {isDragging && dragState && (
                            <div className="absolute -top-6 left-0 bg-blue-600 text-white text-xs px-2 py-0.5 rounded whitespace-nowrap z-50 pointer-events-none">
                              {formatDate(dragState.currentStartDate)} - {formatDate(dragState.currentEndDate)} ({dateDiffInDays(dragState.currentStartDate, dragState.currentEndDate) + 1} days)
                            </div>
                          )}
                          
                          <div 
                            className={`h-7 relative overflow-hidden ${isDragging ? 'shadow-lg ring-2 ring-blue-400' : ''}`} 
                            style={{ 
                              backgroundColor: barColor,
                              backgroundImage: isOnHold ? 'repeating-linear-gradient(45deg, transparent, transparent 4px, rgba(255,255,255,0.1) 4px, rgba(255,255,255,0.1) 8px)' : 'none',
                              opacity: isDragging ? 0.9 : 1,
                              borderRadius: isDragging ? '9999px' : '0.375rem',
                              transition: 'background-color 0.2s ease, border-radius 0.2s ease-in'
                            }}
                          >
                            {/* Progress fill */}
                            <div
                              className="absolute inset-y-0 left-0 rounded transition-all duration-200"
                              style={{ width: `${task.progress || 0}%`, backgroundColor: progressColor }}
                            ></div>

                            {/* Task name with completed checkmark */}
                            <div className="absolute inset-0 flex items-center px-2 text-xs font-medium truncate z-10 select-none" style={{ color: textColor }}>
                              {isCompleted && (
                                <svg className="w-3 h-3 mr-1 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                                  <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                                </svg>
                              )}
                              {task.name}
                            </div>

                            {/* Resize handles - hidden by default, show on hover */}
                            {!isReadOnly && (
                              <>
                                <div
                                  className="absolute top-0 bottom-0 cursor-ew-resize flex items-center justify-center transition-opacity opacity-0 group-hover:opacity-100"
                                  style={{ 
                                    left: visualWidth < 24 ? '-4px' : '0',
                                    width: '8px',
                                    backgroundColor: 'rgba(255, 255, 255, 0.4)',
                                    zIndex: 20
                                  }}
                                  onPointerDown={(e) => {
                                    e.stopPropagation();
                                    handlePointerDown(e, task._id, "resize-left");
                                  }}
                                >
                                  <div className="w-[2px] h-3 bg-current opacity-60 rounded-full"></div>
                                </div>
                                <div
                                  className="absolute top-0 bottom-0 cursor-ew-resize flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                                  style={{ 
                                    right: visualWidth < 24 ? '-4px' : '0',
                                    width: '8px',
                                    backgroundColor: 'rgba(255, 255, 255, 0.4)',
                                    zIndex: 20
                                  }}
                                  onPointerDown={(e) => {
                                    e.stopPropagation();
                                    handlePointerDown(e, task._id, "resize-right");
                                  }}
                                >
                                  <div className="w-[2px] h-3 bg-current opacity-60 rounded-full"></div>
                                </div>
                              </>
                            )}

                            {/* Dependency handle - only show if not read-only */}
                            {!isReadOnly && (
                              <div
                                className="absolute right-0 top-1/2 -translate-y-1/2 translate-x-1/2 w-3 h-3 rounded-full border-2 border-white cursor-crosshair opacity-0 group-hover:opacity-100 z-20"
                                style={{ backgroundColor: progressColor }}
                                onMouseDown={(e) => handleDependencyHandleMouseDown(e, task._id)}
                                title="Drag to create dependency"
                              ></div>
                            )}
                          </div>
                        </div>
                      </>
                    );
                  })()
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
