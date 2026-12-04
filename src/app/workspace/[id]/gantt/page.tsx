"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useParams, useRouter } from "next/navigation";
import { GanttChartManager, GanttChartData } from "@/components/gantt/GanttChartManager";
import { GanttTaskTable } from "@/components/gantt/GanttTaskTable";
import { GanttTimeline } from "@/components/gantt/GanttTimeline";
import { GanttTask, WorkspaceMember, ColorByMode } from "@/components/gantt/types";
import { debounce, getTodayString, addDays, filterTasksByStatus, GANTT_HEADER_HEIGHT, GANTT_ROW_HEIGHT, GANTT_ADD_LINK_ROW_HEIGHT, GANTT_BOTTOM_LINK_ROW_HEIGHT } from "@/components/gantt/ganttUtils";
import { COLOR_THEMES } from "@/components/gantt/colorThemes";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Plus,
  Calendar,
  FileUp,
  Sparkles,
  Loader2,
  Check,
  ChevronDown,
  ChevronUp,
  Search,
  Download,
  Maximize2,
  Minimize2,
  ZoomIn,
  ZoomOut,
  Maximize,
  Palette,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/axios";
import { getSpaceUrl } from "@/lib/workspaceNavigation";
import { GanttWizard } from "@/components/tasks/gantt/GanttWizard";
import { type PromptAnswers, generateProject, scheduleProject, formatDay } from "@/lib/gantt/ganttEngine";
import { toPng } from "html-to-image";
import { jsPDF } from "jspdf";

export default function GanttPage() {
  const params = useParams();
  const router = useRouter();
  const workspaceId = params?.id as string;

  const [charts, setCharts] = useState<GanttChartData[]>([]);
  const [selectedChartId, setSelectedChartId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [showWizard, setShowWizard] = useState(false);
  const [showPdfUpload, setShowPdfUpload] = useState(false);
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [zoomLevel, setZoomLevel] = useState<"days" | "weeks" | "months">("days");
  const [customDayWidth, setCustomDayWidth] = useState<number | null>(null);
  const [expandedAll, setExpandedAll] = useState(true);
  const [splitPosition, setSplitPosition] = useState(45); // percentage
  const [statusFilter, setStatusFilter] = useState<"all" | "in-progress" | "completed">("all");
  const [isReadOnly, setIsReadOnly] = useState(false);
  const [isWorkspaceAdmin, setIsWorkspaceAdmin] = useState(false);
  const [memberAccessLevel, setMemberAccessLevel] = useState<"view" | "edit">("view");
  const [roleCheckFailed, setRoleCheckFailed] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [colorTheme, setColorTheme] = useState<string>("default");
  const [colorByMode, setColorByMode] = useState<ColorByMode>("status");
  const [isExporting, setIsExporting] = useState(false);
  const [workspaceName, setWorkspaceName] = useState<string>("");
  
  // Link to Space state
  const [showLinkDialog, setShowLinkDialog] = useState(false);
  const [spaces, setSpaces] = useState<any[]>([]);
  const [selectedSpaceId, setSelectedSpaceId] = useState<string>("");
  const [spaceLists, setSpaceLists] = useState<any[]>([]);
  const [selectedListId, setSelectedListId] = useState<string>("");
  const [syncEnabled, setSyncEnabled] = useState(true);
  const [isLinking, setIsLinking] = useState(false);
  const [linkedSpaceName, setLinkedSpaceName] = useState<string>("");
  const [isSyncing, setIsSyncing] = useState(false);
  const [showDeleteTaskDialog, setShowDeleteTaskDialog] = useState<{
    taskId: string;
    hasLinkedTask: boolean;
  } | null>(null);
  const [deleteSpaceTaskToo, setDeleteSpaceTaskToo] = useState(false);

  const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const starterCreatedRef = useRef<Set<string>>(new Set());

  const selectedChart = charts.find((c) => c._id === selectedChartId);

  // Convert backend tasks to GanttTask format
  const tasks: GanttTask[] = (selectedChart?.tasks || []).map((task: any) => {
    const startDate = task.start || task.startDate || getTodayString();
    // Backend stores start + duration (inclusive day count) and no end date.
    // Derive the display end date so bars/table show the real span instead of
    // a bogus fallback. Saved data is never modified.
    const endDate =
      task.end ||
      task.endDate ||
      (task.isMilestone
        ? startDate
        : addDays(startDate, Math.max((task.duration || 3) - 1, 0)));
    return {
    _id: task.id || task._id,
    name: task.name,
    phase: task.phase || "",
    assignee: task.assignee || "",
    assigneeId: task.assigneeId,
    startDate,
    endDate,
    duration: task.duration || 3,
    progress: task.progress || 0,
    dependsOn: task.dependsOn || [],
    color: task.color,
    parentId: task.parent || task.parentId,
    wbs: task.wbs,
    order: task.order,
    status: task.status || "not-started",
    isMilestone: task.isMilestone || false,
    isCollapsed: task.isCollapsed || false,
    linkedTaskId: task.linkedTaskId || undefined,
    };
  });

  // Apply status filter
  const filteredTasks = filterTasksByStatus(tasks, statusFilter);
  // Members need explicit "Can edit" access; admins always can
  const canEditTasks = isWorkspaceAdmin || memberAccessLevel === "edit";
  const chartReadOnly = isReadOnly || !canEditTasks;

  const fetchCharts = async (silent = false) => {
    if (!silent) {
      setIsLoading(true);
      setLoadError(null);
    }

    try {
      const res = await api.get(`/gantt?workspaceId=${workspaceId}`, { timeout: 10000 });
      setCharts(res.data);

      if (!selectedChartId && res.data.length > 0) {
        setSelectedChartId(res.data[0]._id);
      }
      setLoadError(null);
    } catch (error: any) {
      const errorMsg = error.response?.data?.message || "Failed to load charts";
      toast.error(errorMsg);
      setLoadError(errorMsg);
    } finally {
      setIsLoading(false);
    }
  };

  const fetchMembers = async () => {
    try {
      const res = await api.get(`/workspaces/${workspaceId}/members`);
      setMembers(res.data.data || []);
    } catch (error: any) {
      console.error("Failed to load members:", error);
    }
  };

  const fetchUserRole = async () => {
    try {
      const res = await api.get(`/workspaces/${workspaceId}`);
      const userId = localStorage.getItem('userId');
      
      if (res.data.success) {
        const workspace = res.data.data;
        setWorkspaceName(workspace.name || "");
        const userMembership = workspace.members.find((m: any) =>
          (m.user._id || m.user) === userId
        );

        // Owner/admin manage everything; other members see only their tasks
        const isOwner = (workspace.owner?._id || workspace.owner) === userId;
        const role = userMembership?.role;
        const isAdmin = isOwner || role === 'owner' || role === 'admin';
        setIsWorkspaceAdmin(isAdmin);
        setMemberAccessLevel(isAdmin ? 'edit' : (userMembership?.accessLevel === 'edit' ? 'edit' : 'view'));

        // Only guest role is read-only
        const isGuest = role === 'guest';
        setIsReadOnly(isGuest);
        setRoleCheckFailed(false);
      } else {
        // If can't determine role, default to read-only
        setIsReadOnly(true);
        setRoleCheckFailed(true);
      }
    } catch (error: any) {
      console.error("Failed to check user role:", error);
      // Default to read-only if role check fails
      setIsReadOnly(true);
      setRoleCheckFailed(true);
    }
  };

  useEffect(() => {
    if (workspaceId) {
      fetchCharts();
      fetchMembers();
      fetchUserRole();
    }
  }, [workspaceId]);
  
  // Fetch linked space name and sync from Space when chart changes
  useEffect(() => {
    const fetchLinkedSpaceNameAndSync = async () => {
      if (selectedChart?.linkedSpace) {
        try {
          const res = await api.get(`/spaces/${selectedChart.linkedSpace}`);
          setLinkedSpaceName(res.data.data?.name || "");
        } catch (error) {
          console.error("Failed to fetch linked space name:", error);
        }
        
        // Pull updates from Space on chart load
        await syncSpaceTasksToGantt();
      } else {
        setLinkedSpaceName("");
      }
    };
    fetchLinkedSpaceNameAndSync();
  }, [selectedChart?.linkedSpace]);

  // Load color settings from localStorage
  useEffect(() => {
    if (selectedChartId) {
      try {
        const savedTheme = localStorage.getItem(`gantt-theme-${selectedChartId}`);
        const savedColorBy = localStorage.getItem(`gantt-colorby-${selectedChartId}`);
        const savedSplit = localStorage.getItem(`gantt-split-${selectedChartId}`);
        
        if (savedTheme && COLOR_THEMES.find(t => t.id === savedTheme)) {
          setColorTheme(savedTheme);
        } else {
          setColorTheme('default');
        }
        
        if (savedColorBy && ['task', 'status', 'assignee'].includes(savedColorBy)) {
          setColorByMode(savedColorBy as ColorByMode);
        } else {
          setColorByMode('status');
        }
        
        if (savedSplit) {
          const splitNum = parseFloat(savedSplit);
          if (!isNaN(splitNum) && splitNum >= 20 && splitNum <= 80) {
            setSplitPosition(splitNum);
          }
        }
      } catch (e) {
        // localStorage might be blocked, use defaults
        setColorTheme('default');
        setColorByMode('status');
      }
    }
  }, [selectedChartId]);

  // Create starter tasks if chart is empty (only once per chart)
  useEffect(() => {
    if (
      selectedChart &&
      tasks.length === 0 &&
      !starterCreatedRef.current.has(selectedChart._id)
    ) {
      starterCreatedRef.current.add(selectedChart._id);

      const today = getTodayString();
      const starterTasks: GanttTask[] = [
        {
          _id: `task-${Date.now()}-1`,
          name: "Summary task",
          phase: "Phase 1",
          assignee: "",
          startDate: today,
          endDate: addDays(today, 7),
          duration: 7,
          progress: 0,
          dependsOn: [],
          order: 0,
          status: "not-started",
          isMilestone: false,
        },
        {
          _id: `task-${Date.now()}-2`,
          name: "Task 1",
          phase: "Phase 1",
          assignee: "",
          startDate: today,
          endDate: addDays(today, 3),
          duration: 3,
          progress: 0,
          dependsOn: [],
          parentId: `task-${Date.now()}-1`,
          order: 0,
          status: "not-started",
          isMilestone: false,
        },
      ];

      saveTasksToBackend(starterTasks);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedChart?._id]);

  const saveTasksToBackend = async (updatedTasks: GanttTask[]) => {
    if (!selectedChart) return;

    const backendTasks = updatedTasks.map((task) => ({
      id: task._id,
      name: task.name,
      phase: task.phase,
      assignee: task.assignee,
      assigneeId: task.assigneeId,
      start: task.startDate,
      end: task.endDate,
      duration: task.duration,
      progress: task.progress,
      dependsOn: task.dependsOn,
      color: task.color,
      parent: task.parentId,
      wbs: task.wbs,
      order: task.order,
      status: task.status,
      isMilestone: task.isMilestone,
      isCollapsed: task.isCollapsed,
      linkedTaskId: task.linkedTaskId || null,
    }));

    try {
      setSaveStatus("saving");
      console.log('[GANTT-MOVE] API request sent');
      await api.put(`/gantt/${selectedChart._id}`, { tasks: backendTasks });
      console.log('[GANTT-MOVE] API response received');

      setSaveStatus("saved");
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = setTimeout(() => setSaveStatus("idle"), 2000);

      // Update local charts state without refetching
      setCharts(prevCharts => {
        const newCharts = prevCharts.map(chart => 
          chart._id === selectedChart._id 
            ? { ...chart, tasks: backendTasks, updatedAt: new Date().toISOString() }
            : chart
        );
        console.log('[GANTT-MOVE] Local charts state updated');
        return newCharts;
      });
    } catch (error: any) {
      toast.error(error.response?.data?.message || "Failed to save");
      setSaveStatus("idle");
    }
  };

  const debouncedSave = useCallback(
    debounce((tasks: GanttTask[]) => saveTasksToBackend(tasks), 1000),
    [selectedChart?._id]
  );

  const handleTaskUpdate = (taskId: string, updates: Partial<GanttTask>) => {
    if (chartReadOnly) return;
    console.log('[GANTT-MOVE] handleTaskUpdate called for task:', taskId, 'updates:', updates);
    
    // Log current state before update
    const beforeTask = tasks.find(t => t._id === taskId);
    console.log('[GANTT-MOVE] Before - Task dates:', { 
      id: taskId, 
      name: beforeTask?.name,
      startDate: beforeTask?.startDate, 
      endDate: beforeTask?.endDate 
    });
    
    const updatedTasks = tasks.map((t) => {
      if (t._id === taskId) {
        const updated = { ...t, ...updates };
        console.log('[GANTT-MOVE] After - Task dates:', {
          id: t._id,
          name: t.name,
          startDate: updated.startDate,
          endDate: updated.endDate
        });
        return updated;
      }
      return t;
    });
    
    // Check if any OTHER tasks changed
    tasks.forEach((originalTask, index) => {
      const updatedTask = updatedTasks[index];
      if (originalTask._id !== taskId && 
          (originalTask.startDate !== updatedTask.startDate || 
           originalTask.endDate !== updatedTask.endDate)) {
        console.log('[GANTT-MOVE] ⚠️ OTHER TASK MOVED!', {
          id: updatedTask._id,
          name: updatedTask.name,
          oldStart: originalTask.startDate,
          newStart: updatedTask.startDate,
          oldEnd: originalTask.endDate,
          newEnd: updatedTask.endDate,
          cause: 'handleTaskUpdate'
        });
      }
    });
    
    debouncedSave(updatedTasks);
    
    // Sync to Space if linked and syncEnabled
    if (selectedChart?.linkedSpace && selectedChart?.syncEnabled) {
      const updatedTask = updatedTasks.find(t => t._id === taskId);
      if (updatedTask?.linkedTaskId) {
        debouncedSyncTaskToSpace(updatedTask);
      }
    }
  };
  
  // Map Gantt status to Space task status.
  // Space Task.status is a fixed enum whose board columns are:
  //   todo -> To Do, inprogress -> In Progress, review -> In Review,
  //   done -> Done, cancelled -> Cancelled. ('blocked' is storable but has
  //   no board column, so On Hold maps to 'review'.)
  const mapGanttStatusToSpaceStatus = (ganttStatus?: string): string => {
    const normalized = (ganttStatus || 'not-started').toLowerCase().replace(/[-_\s]/g, '');
    switch (normalized) {
      case 'inprogress':
        return 'inprogress';
      case 'completed':
        return 'done';
      case 'onhold':
        return 'review';
      case 'notstarted':
      case 'open':
      default:
        return 'todo';
    }
  };

  // Map Space status back to Gantt status (reverse of the mapping above)
  const mapSpaceStatusToGanttStatus = (spaceStatus: string): 'not-started' | 'in-progress' | 'completed' | 'on-hold' => {
    switch (spaceStatus) {
      case 'inprogress':
        return 'in-progress';
      case 'done':
        return 'completed';
      case 'review':
      case 'blocked':
        return 'on-hold';
      case 'cancelled':
        return 'not-started';
      case 'todo':
      default:
        return 'not-started';
    }
  };

  // Resolve a Gantt assignee to a real workspace member user id, or undefined.
  // Never sends an assignee that is not an actual workspace member.
  const resolveSpaceAssigneeId = (ganttTask: GanttTask): string | undefined => {
    if (ganttTask.assigneeId && members.some((m) => m._id === ganttTask.assigneeId)) {
      return ganttTask.assigneeId;
    }
    if (ganttTask.assignee) {
      const member = members.find(
        (m) => m.name.toLowerCase() === ganttTask.assignee.toLowerCase()
      );
      return member?._id;
    }
    return undefined;
  };

  // Build the Space task payload shared by link, create and sync.
  const buildSpaceTaskPayload = (ganttTask: GanttTask, parentTaskId?: string) => {
    const startDate = ganttTask.startDate ? new Date(ganttTask.startDate + 'T00:00:00Z') : undefined;
    const dueDate = ganttTask.endDate ? new Date(ganttTask.endDate + 'T23:59:59Z') : undefined;

    let description = '';
    if (ganttTask.phase) {
      description = `Phase: ${ganttTask.phase}\n`;
    }
    description += `📊 Synced from Gantt Chart: ${selectedChart?.title || 'Gantt'}`;

    const payload: any = {
      title: ganttTask.name,
      status: mapGanttStatusToSpaceStatus(ganttTask.status),
      startDate,
      dueDate,
      isMilestone: ganttTask.isMilestone || false,
      description,
    };

    const assigneeId = resolveSpaceAssigneeId(ganttTask);
    if (assigneeId) payload.assignee = assigneeId;
    if (parentTaskId) payload.parentTask = parentTaskId;
    return payload;
  };
  
  // Sync single Gantt task to Space (debounced)
  const syncTaskToSpace = async (ganttTask: GanttTask) => {
    if (!ganttTask.linkedTaskId || !selectedChart?.linkedSpace || !selectedChart?.linkedList) return;
    if (!canEditTasks) {
      console.warn(`[GANTT-SYNC] No permission to sync task ${ganttTask.linkedTaskId}`);
      return;
    }

    try {
      const updateData = buildSpaceTaskPayload(ganttTask);
      await api.patch(`/tasks/${ganttTask.linkedTaskId}`, updateData);
      console.log('[GANTT-SYNC] Synced task to Space:', ganttTask.name);
    } catch (error: any) {
      if (error?.response?.status === 403) {
        console.warn(`[GANTT-SYNC] No permission to sync task ${ganttTask.linkedTaskId}`);
        toast.error("You don't have permission to edit this task");
      } else {
        console.error('[GANTT-SYNC] Failed to sync task:', error);
        // Keep the Gantt change; just notify that the Space copy is stale
        toast.error("Sync failed", {
          description: `Could not update "${ganttTask.name}" in Space`,
        });
      }
    }
  };

  const debouncedSyncTaskToSpace = useCallback(
    debounce((task: GanttTask) => syncTaskToSpace(task), 1500),
    [selectedChart?.linkedSpace, selectedChart?.syncEnabled, members, canEditTasks]
  );
  
  // Sync Space tasks to Gantt (pull on load)
  const syncSpaceTasksToGantt = async () => {
    if (!selectedChart?.linkedSpace || !selectedChart?.linkedList || !selectedChart?.syncEnabled) {
      return;
    }
    
    setIsSyncing(true);
    try {
      // Fetch all Space tasks from the linked list
      const res = await api.get(`/lists/${selectedChart.linkedList}/tasks`);
      const spaceTasks = res.data.data || [];
      
      // Build a map of linkedTaskId -> spaceTask
      const spaceTaskMap = new Map();
      spaceTasks.forEach((spaceTask: any) => {
        spaceTaskMap.set(spaceTask._id, spaceTask);
      });
      
      // Update Gantt tasks if Space task is newer
      let updated = false;
      const updatedTasks = tasks.map(ganttTask => {
        if (!ganttTask.linkedTaskId) return ganttTask;
        
        const spaceTask = spaceTaskMap.get(ganttTask.linkedTaskId);
        if (!spaceTask) return ganttTask;
        
        // Compare updatedAt timestamps
        const ganttUpdatedAt = new Date(selectedChart.updatedAt || 0).getTime();
        const spaceUpdatedAt = new Date(spaceTask.updatedAt || 0).getTime();
        
        // If Space task is newer, update Gantt task
        if (spaceUpdatedAt > ganttUpdatedAt) {
          updated = true;
          
          // Parse dates from Space task
          const startDate = spaceTask.startDate 
            ? new Date(spaceTask.startDate).toISOString().split('T')[0]
            : ganttTask.startDate;
          const endDate = spaceTask.dueDate
            ? new Date(spaceTask.dueDate).toISOString().split('T')[0]
            : ganttTask.endDate;
          
          // Calculate duration
          const start = new Date(startDate);
          const end = new Date(endDate);
          const duration = Math.max(1, Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1);
          
          // Find assignee name from ID
          let assigneeName = ganttTask.assignee;
          let assigneeId = ganttTask.assigneeId;
          if (spaceTask.assignee) {
            const member = members.find(m => m._id === spaceTask.assignee);
            if (member) {
              assigneeName = member.name;
              assigneeId = member._id;
            }
          }
          
          return {
            ...ganttTask,
            name: spaceTask.title || ganttTask.name,
            status: mapSpaceStatusToGanttStatus(spaceTask.status),
            startDate,
            endDate,
            duration,
            assignee: assigneeName,
            assigneeId: assigneeId,
            isMilestone: spaceTask.isMilestone || ganttTask.isMilestone,
          };
        }
        
        return ganttTask;
      });
      
      if (updated) {
        await saveTasksToBackend(updatedTasks);
        console.log('[GANTT-SYNC] Pulled updates from Space');
      }
    } catch (error: any) {
      console.error('[GANTT-SYNC] Failed to sync from Space:', error);
    } finally {
      setIsSyncing(false);
    }
  };
  
  // Push every Gantt task to the linked Space list: create missing Space
  // tasks, update existing ones with the mapped status/dates/name.
  // Never deletes anything. Returns counts for the toast.
  const pushTasksToSpace = async (): Promise<{ created: number; updated: number; failed: number }> => {
    if (!selectedChart?.linkedSpace || !selectedChart?.linkedList) {
      return { created: 0, updated: 0, failed: 0 };
    }

    // Work on a mutable copy so parent linkedTaskIds are visible to children
    const workingTasks = tasks.map((t) => ({ ...t }));
    const findWorking = (id: string) => workingTasks.find((t) => t._id === id);

    // Parents before children so parentTask ids exist when needed
    const sorted = [...workingTasks].sort((a, b) => {
      if (!a.parentId && b.parentId) return -1;
      if (a.parentId && !b.parentId) return 1;
      return 0;
    });

    let created = 0;
    let updated = 0;
    let failed = 0;

    for (const ganttTask of sorted) {
      try {
        let parentSpaceTaskId: string | undefined;
        if (ganttTask.parentId) {
          parentSpaceTaskId = findWorking(ganttTask.parentId)?.linkedTaskId || undefined;
        }

        if (ganttTask.linkedTaskId) {
          // Existing link: push the current Gantt values to the Space task
          try {
            await api.patch(`/tasks/${ganttTask.linkedTaskId}`, buildSpaceTaskPayload(ganttTask));
            updated++;
            continue;
          } catch (patchError: any) {
            // Space task was deleted -> recreate it below
            if (patchError?.response?.status !== 404) throw patchError;
          }
        }

        const response = await api.post(
          `/lists/${selectedChart.linkedList}/tasks`,
          buildSpaceTaskPayload(ganttTask, parentSpaceTaskId)
        );
        const spaceTaskId = response.data?.data?._id;
        if (spaceTaskId) {
          ganttTask.linkedTaskId = spaceTaskId;
          created++;
        }
      } catch (error: any) {
        console.error('[GANTT-SYNC] Sync-now failed for task:', ganttTask.name, error);
        failed++;
      }
    }

    // Persist any newly assigned linkedTaskIds
    if (workingTasks.some((t, i) => t.linkedTaskId !== tasks[i]?.linkedTaskId)) {
      await saveTasksToBackend(workingTasks);
    }

    return { created, updated, failed };
  };

  // Manual sync now function
  const handleSyncNow = async () => {
    if (!selectedChart?.linkedSpace || !selectedChart?.linkedList) {
      toast.error("Chart is not linked to a Space");
      return;
    }

    setIsSyncing(true);
    try {
      toast.info("Syncing with Space...", { id: "gantt-sync-now" });
      const { created, updated, failed } = await pushTasksToSpace();
      await syncSpaceTasksToGantt();
      if (failed > 0) {
        toast.error(`Sync finished with ${failed} failure(s)`, { id: "gantt-sync-now" });
      } else {
        toast.success(`Sync complete — ${created} created, ${updated} updated`, { id: "gantt-sync-now" });
      }
    } finally {
      setIsSyncing(false);
    }
  };

  const handleColorThemeChange = (themeId: string) => {
    setColorTheme(themeId);
    if (selectedChartId) {
      try {
        localStorage.setItem(`gantt-theme-${selectedChartId}`, themeId);
      } catch (e) {
        // localStorage might be blocked, ignore
      }
    }
  };

  const handleColorByChange = (mode: ColorByMode) => {
    setColorByMode(mode);
    if (selectedChartId) {
      try {
        localStorage.setItem(`gantt-colorby-${selectedChartId}`, mode);
      } catch (e) {
        // localStorage might be blocked, ignore
      }
    }
  };

  const handleTaskAdd = async (parentId?: string, isMilestone?: boolean) => {
    const today = getTodayString();
    const newTask: GanttTask = {
      _id: `task-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      name: isMilestone ? "New Milestone" : "New Task",
      phase: "Phase 1",
      assignee: "",
      startDate: today,
      endDate: isMilestone ? today : addDays(today, 3),
      duration: isMilestone ? 0 : 3,
      progress: 0,
      dependsOn: [],
      parentId,
      order: tasks.filter((t) => t.parentId === parentId).length,
      status: "not-started",
      isMilestone: isMilestone || false,
    };
    
    // If linked to Space and sync enabled, create Space task
    if (selectedChart?.linkedSpace && selectedChart?.linkedList && selectedChart?.syncEnabled) {
      try {
        // Find parent Space task if this is a subtask
        let parentTaskId = undefined;
        if (parentId) {
          const parentTask = tasks.find(t => t._id === parentId);
          if (parentTask?.linkedTaskId) {
            parentTaskId = parentTask.linkedTaskId;
          }
        }
        
        // Create the Space task
        const taskData = buildSpaceTaskPayload(newTask, parentTaskId);

        const response = await api.post(`/lists/${selectedChart.linkedList}/tasks`, taskData);
        const createdTask = response.data.data;
        
        // Add linkedTaskId to new task
        newTask.linkedTaskId = createdTask._id;
        
        console.log('[GANTT-SYNC] Created Space task for new Gantt task:', newTask.name);
      } catch (error: any) {
        console.error('[GANTT-SYNC] Failed to create Space task:', error);
        // Continue without Space task - user can still create Gantt task
      }
    }
    
    saveTasksToBackend([...tasks, newTask]);
  };

  const handleTaskDelete = (taskId: string) => {
    const task = tasks.find(t => t._id === taskId);
    const hasLinkedTask = !!task?.linkedTaskId;
    
    setShowDeleteTaskDialog({ taskId, hasLinkedTask });
    setDeleteSpaceTaskToo(false); // Reset checkbox
  };

  const confirmDeleteTask = async () => {
    if (!showDeleteTaskDialog) return;
    
    const { taskId, hasLinkedTask } = showDeleteTaskDialog;
    const task = tasks.find(t => t._id === taskId);
    
    // If user wants to delete Space task too, do that first
    if (hasLinkedTask && deleteSpaceTaskToo && task?.linkedTaskId) {
      try {
        await api.delete(`/tasks/${task.linkedTaskId}`);
        console.log('[GANTT-SYNC] Deleted Space task:', task.linkedTaskId);
      } catch (error: any) {
        console.error('[GANTT-SYNC] Failed to delete Space task:', error);
        toast.error("Failed to delete Space task, but Gantt task will be removed");
      }
    }
    
    // Delete Gantt task (and its children)
    const updatedTasks = tasks.filter((t) => t._id !== taskId && t.parentId !== taskId);
    await saveTasksToBackend(updatedTasks);
    
    setShowDeleteTaskDialog(null);
    toast.success("Task deleted");
  };

  const handleTaskDuplicate = (taskId: string) => {
    const task = tasks.find((t) => t._id === taskId);
    if (!task) return;

    const duplicated: GanttTask = {
      ...task,
      _id: `task-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      name: `${task.name} (Copy)`,
    };
    saveTasksToBackend([...tasks, duplicated]);
    toast.success("Task duplicated");
  };

  const handleExpandAll = () => {
    const updatedTasks = tasks.map((t) => ({ ...t, isCollapsed: false }));
    saveTasksToBackend(updatedTasks);
    setExpandedAll(true);
  };

  const handleCollapseAll = () => {
    const updatedTasks = tasks.map((t) => ({ ...t, isCollapsed: true }));
    saveTasksToBackend(updatedTasks);
    setExpandedAll(false);
  };

  const handleExportCSV = () => {
    if (isExporting) return;
    
    const headers = ["WBS", "Task Name", "Status", "Assigned", "Start", "End", "Progress"];
    const rows = tasks.map((t) => [
      t.wbs || "",
      t.name,
      t.status || "not-started",
      members.find((m) => m._id === t.assigneeId)?.name || "",
      t.startDate,
      t.endDate,
      `${t.progress || 0}%`,
    ]);

    const csv = [headers, ...rows].map((row) => row.join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const today = new Date().toISOString().split('T')[0];
    a.download = `gantt-${selectedChart?.title || "chart"}-${today}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Gantt exported as CSV");
  };
  
  // Link to Space functions
  const fetchSpaces = async () => {
    try {
      const res = await api.get(`/workspaces/${workspaceId}/spaces`);
      // Only show spaces from the current workspace (already filtered by endpoint)
      setSpaces(res.data.data || []);
    } catch (error: any) {
      console.error("Failed to load spaces:", error);
      toast.error("Could not load spaces");
      setSpaces([]); // Set empty array so dialog stays usable
    }
  };
  
  const fetchSpaceLists = async (spaceId: string) => {
    if (!spaceId) {
      setSpaceLists([]);
      return;
    }
    try {
      const res = await api.get(`/spaces/${spaceId}/lists`);
      setSpaceLists(res.data.data || []);
    } catch (error: any) {
      console.error("Failed to load lists:", error);
      toast.error("Failed to load lists");
      setSpaceLists([]);
    }
  };
  
  const handleOpenLinkDialog = async () => {
    setShowLinkDialog(true);
    await fetchSpaces();
    if (selectedChart?.linkedSpace) {
      setSelectedSpaceId(selectedChart.linkedSpace);
      await fetchSpaceLists(selectedChart.linkedSpace);
      if (selectedChart?.linkedList) {
        setSelectedListId(selectedChart.linkedList);
      }
    }
  };
  
  const handleLinkToSpace = async () => {
    if (!selectedChart || !selectedSpaceId || !selectedListId) {
      toast.error("Please select a Space and List");
      return;
    }
    
    setIsLinking(true);
    try {
      // Step 1: Get the Space to verify permissions and get its data
      const spaceRes = await api.get(`/spaces/${selectedSpaceId}`);
      const space = spaceRes.data.data;
      const spaceName = space.name;
      
      // CRITICAL: Verify the Space belongs to the same workspace as the Gantt chart
      if (space.workspace !== workspaceId) {
        toast.error("This Space belongs to a different workspace");
        setIsLinking(false);
        return;
      }
      
      // Step 2: Check permissions - user must be able to create tasks (not VIEW-only)
      const userId = localStorage.getItem('userId');
      const userMembership = space.members?.find((m: any) => 
        (m.user._id || m.user) === userId
      );
      
      if (!userMembership) {
        toast.error("You are not a member of this Space");
        setIsLinking(false);
        return;
      }
      
      if (userMembership.permissionLevel === 'VIEW') {
        toast.error("You need COMMENT, EDIT, or FULL permission to link to this Space");
        setIsLinking(false);
        return;
      }
      
      // Step 3: Create Space tasks from Gantt tasks (only ones not already
      // linked). If the link target changed, existing linkedTaskIds point at
      // the old list, so every task needs a fresh Space task in the new list.
      const isNewTarget =
        selectedChart.linkedSpace !== selectedSpaceId ||
        selectedChart.linkedList !== selectedListId;
      const tasksToCreate = isNewTarget
        ? filteredTasks
        : filteredTasks.filter(t => !t.linkedTaskId);
      
      if (tasksToCreate.length === 0) {
        // All tasks already linked, just update the link settings
        await api.put(`/gantt/${selectedChart._id}`, {
          linkedSpace: selectedSpaceId,
          linkedList: selectedListId,
          syncEnabled: syncEnabled,
        });
        
        toast.success("Chart link updated");
        setShowLinkDialog(false);
        await fetchCharts(true);
        setIsLinking(false);
        return;
      }
      
      const createdTaskIds: { ganttTaskId: string; spaceTaskId: string; parentGanttId?: string }[] = [];
      
      // Sort tasks so parents are created before children
      const sortedTasks = [...tasksToCreate].sort((a, b) => {
        if (!a.parentId && b.parentId) return -1;
        if (a.parentId && !b.parentId) return 1;
        return 0;
      });
      
      // Create tasks in sequence (parents first, then children)
      for (const ganttTask of sortedTasks) {
        try {
          // Find parent Space task if this is a subtask
          let parentTaskId = undefined;
          if (ganttTask.parentId) {
            const parentMapping = createdTaskIds.find(m => m.ganttTaskId === ganttTask.parentId);
            parentTaskId = parentMapping?.spaceTaskId;
          }
          
          // Parse dates - Gantt stores as YYYY-MM-DD strings, Space expects Date objects
          const startDate = ganttTask.startDate ? new Date(ganttTask.startDate + 'T00:00:00Z') : undefined;
          const dueDate = ganttTask.endDate ? new Date(ganttTask.endDate + 'T23:59:59Z') : undefined;
          
          // Find assignee by ID if it exists
          let assigneeId = ganttTask.assigneeId;
          if (!assigneeId && ganttTask.assignee) {
            const member = members.find(m => 
              m.name.toLowerCase() === ganttTask.assignee.toLowerCase()
            );
            assigneeId = member?._id;
          }
          
          // Build description with phase and Gantt link marker
          let description = '';
          if (ganttTask.phase) {
            description = `Phase: ${ganttTask.phase}\n`;
          }
          description += `📊 Synced from Gantt Chart: ${selectedChart.title}`;
          
          // Create the Space task - use same format as Space page
          const taskData: any = {
            title: ganttTask.name,
            status: mapGanttStatusToSpaceStatus(ganttTask.status),
            startDate: startDate,
            dueDate: dueDate,
            isMilestone: ganttTask.isMilestone || false,
            description: description,
          };
          
          if (assigneeId) {
            taskData.assignee = assigneeId;
          }
          
          if (parentTaskId) {
            taskData.parentTask = parentTaskId;
          }
          
          const response = await api.post(`/lists/${selectedListId}/tasks`, taskData);
          const createdTask = response.data.data;
          
          createdTaskIds.push({
            ganttTaskId: ganttTask._id,
            spaceTaskId: createdTask._id,
            parentGanttId: ganttTask.parentId
          });
        } catch (error: any) {
          // On first failure, stop immediately and show the real error
          const errorMsg = error.response?.data?.message || error.message || "Failed to create tasks";
          const statusCode = error.response?.status;
          
          console.error(`Failed to create task ${ganttTask.name}:`, {
            status: statusCode,
            message: errorMsg,
            task: ganttTask.name
          });
          
          // Clean up: delete any tasks we created before the failure
          if (createdTaskIds.length > 0) {
            console.log(`Cleaning up ${createdTaskIds.length} tasks created before failure...`);
            for (const { spaceTaskId } of createdTaskIds) {
              try {
                await api.delete(`/tasks/${spaceTaskId}`);
              } catch (cleanupError) {
                console.error('Failed to cleanup task:', cleanupError);
              }
            }
          }
          
          // Show user-friendly error based on status code
          if (statusCode === 403) {
            if (errorMsg.includes('workspace member')) {
              toast.error("Cannot link: You don't have permission to create tasks in this workspace. Your account may be inactive.");
            } else {
              toast.error(`Cannot link: ${errorMsg}`);
            }
          } else {
            toast.error(`Could not link: ${errorMsg}`);
          }
          
          setIsLinking(false);
          return; // Stop here, don't save the link
        }
      }
      
      // Step 5: All tasks created successfully - Update the Gantt chart with linkedTaskIds and link info
      const updatedTasks = tasks.map(task => {
        const mapping = createdTaskIds.find(m => m.ganttTaskId === task._id);
        if (mapping) {
          return {
            id: task._id,
            name: task.name,
            phase: task.phase,
            assignee: task.assignee,
            assigneeId: task.assigneeId,
            start: task.startDate,
            end: task.endDate,
            duration: task.duration,
            progress: task.progress,
            dependsOn: task.dependsOn,
            color: task.color,
            parent: task.parentId,
            wbs: task.wbs,
            order: task.order,
            status: task.status,
            isMilestone: task.isMilestone,
            isCollapsed: task.isCollapsed,
            linkedTaskId: mapping.spaceTaskId
          };
        }
        return {
          id: task._id,
          name: task.name,
          phase: task.phase,
          assignee: task.assignee,
          assigneeId: task.assigneeId,
          start: task.startDate,
          end: task.endDate,
          duration: task.duration,
          progress: task.progress,
          dependsOn: task.dependsOn,
          color: task.color,
          parent: task.parentId,
          wbs: task.wbs,
          order: task.order,
          status: task.status,
          isMilestone: task.isMilestone,
          isCollapsed: task.isCollapsed,
          linkedTaskId: task.linkedTaskId
        };
      });
      
      await api.put(`/gantt/${selectedChart._id}`, {
        linkedSpace: selectedSpaceId,
        linkedList: selectedListId,
        syncEnabled: syncEnabled,
        tasks: updatedTasks
      });
      
      toast.success(`Linked! Created ${createdTaskIds.length} tasks in ${spaceName}`);
      setShowLinkDialog(false);
      await fetchCharts(true);
    } catch (error: any) {
      console.error("Link error:", error);
      toast.error(error.response?.data?.message || "Failed to link to Space");
    } finally {
      setIsLinking(false);
    }
  };
  
  const handleUnlink = async () => {
    if (!selectedChart) return;
    
    try {
      await api.put(`/gantt/${selectedChart._id}`, {
        linkedSpace: null,
        linkedList: null,
        syncEnabled: true
      });
      
      toast.success("Chart unlinked from Space");
      await fetchCharts(true);
    } catch (error: any) {
      toast.error(error.response?.data?.message || "Failed to unlink");
    }
  };
  
  const handleOpenInSpace = async () => {
    if (!selectedChart?.linkedSpace) return;
    try {
      // Verify the space still exists and the user can access it before navigating
      await api.get(`/spaces/${selectedChart.linkedSpace}`);
      router.push(getSpaceUrl(workspaceId, selectedChart.linkedSpace));
    } catch (error: any) {
      const status = error?.response?.status;
      if (status === 404) {
        toast.error("Space not found");
      } else if (status === 403) {
        toast.error("You don't have access to this space");
      } else {
        toast.error("Could not open Space");
      }
    }
  };

  const captureGanttChart = async (): Promise<{ dataUrl: string; width: number; height: number }> => {
    if (!scrollContainerRef.current) {
      throw new Error("Chart not ready");
    }

    let wrapper: HTMLDivElement | null = null;
    
    try {
      const tableContainer = scrollContainerRef.current;
      const originalScrollLeft = tableContainer.scrollLeft;
      const originalScrollTop = tableContainer.scrollTop;

      // Find the parent Gantt Chart Area
      const ganttChartArea = tableContainer.closest('[data-gantt-area]') as HTMLElement;
      if (!ganttChartArea) {
        throw new Error("Could not find Gantt chart container");
      }

      // Locate the two panes by data attribute (robust against DOM order changes)
      const tablePane = ganttChartArea.querySelector('[data-gantt-pane="table"]') as HTMLElement | null;
      const timelinePane = ganttChartArea.querySelector('[data-gantt-pane="timeline"]') as HTMLElement | null;
      const tableScroller = tablePane?.querySelector('.overflow-auto') as HTMLElement | null;
      const timelineScroller = timelinePane?.querySelector('.overflow-auto') as HTMLElement | null;

      // Constants from components (shared with GanttTaskTable/GanttTimeline)
      const ROW_HEIGHT = GANTT_ROW_HEIGHT;
      const HEADER_HEIGHT = GANTT_HEADER_HEIGHT;
      const FALLBACK_TABLE_WIDTH = 890;

      // Measure the REAL full content widths (scrollWidth includes everything,
      // regardless of current scroll position or viewport clipping)
      const TABLE_WIDTH = tableScroller?.scrollWidth || FALLBACK_TABLE_WIDTH;
      const TIMELINE_WIDTH = Math.max(
        timelineScroller?.scrollWidth || 0,
        1
      );
      
      // Calculate date range (used for the header info line)
      let minDate = filteredTasks.length > 0 ? filteredTasks[0].startDate : getTodayString();
      let maxDate = filteredTasks.length > 0 ? filteredTasks[0].endDate : getTodayString();
      filteredTasks.forEach((task) => {
        if (task.startDate < minDate) minDate = task.startDate;
        if (task.endDate > maxDate) maxDate = task.endDate;
      });

      // Calculate total dimensions (include the table's extra add-link rows so
      // the clone isn't clipped). Add-link rows only render when the user can
      // manage tasks (admin, not read-only).
      const showAddRows = !chartReadOnly && isWorkspaceAdmin;
      let rowsHeight = 0;
      filteredTasks.forEach((task) => {
        rowsHeight += ROW_HEIGHT;
        const hasChildren = filteredTasks.some((t) => t.parentId === task._id);
        if (hasChildren && !task.isCollapsed && showAddRows) {
          rowsHeight += GANTT_ADD_LINK_ROW_HEIGHT;
        }
      });
      if (showAddRows) rowsHeight += GANTT_BOTTOM_LINK_ROW_HEIGHT;
      const CONTENT_HEIGHT = HEADER_HEIGHT + rowsHeight;
      const HEADER_BLOCK_HEIGHT = 80;
      const LEGEND_HEIGHT = 60;
      const totalWidth = TABLE_WIDTH + TIMELINE_WIDTH;
      const totalHeight = HEADER_BLOCK_HEIGHT + CONTENT_HEIGHT + LEGEND_HEIGHT;

      // Create clone
      const clone = ganttChartArea.cloneNode(true) as HTMLElement;
      
      // Off-viewport-but-rendered wrapper: stays inside the viewport (fixed at
      // 0,0 behind the page content) so html-to-image's foreignObject captures
      // real pixels. Do NOT use negative offsets / opacity 0 / display none —
      // those produce blank exports.
      wrapper = document.createElement('div');
      wrapper.style.position = 'fixed';
      wrapper.style.top = '0';
      wrapper.style.left = '0';
      wrapper.style.zIndex = '-1';
      wrapper.style.pointerEvents = 'none';
      wrapper.style.width = `${totalWidth}px`;
      wrapper.style.height = `${totalHeight}px`;
      wrapper.style.overflow = 'visible';
      wrapper.style.backgroundColor = '#ffffff';
      
      // Style the clone container
      clone.style.width = `${totalWidth}px`;
      clone.style.height = `${CONTENT_HEIGHT}px`;
      clone.style.overflow = 'visible';
      clone.style.position = 'absolute';
      clone.style.top = `${HEADER_BLOCK_HEIGHT}px`;
      clone.style.left = '0';
      clone.style.display = 'flex';
      
      // Fix table pane - no percentage width, use fixed width
      const clonedTablePane = clone.querySelector('[data-gantt-pane="table"]') as HTMLElement;
      if (clonedTablePane) {
        clonedTablePane.style.width = `${TABLE_WIDTH}px`;
        clonedTablePane.style.minWidth = `${TABLE_WIDTH}px`;
        clonedTablePane.style.maxWidth = `${TABLE_WIDTH}px`;
        clonedTablePane.style.overflow = 'visible';
        clonedTablePane.style.flexShrink = '0';
        
        // Remove sticky positioning from table header
        const tableHeader = clonedTablePane.querySelector('.sticky') as HTMLElement;
        if (tableHeader) {
          tableHeader.style.position = 'static';
        }
      }
      
      // Hide resizer
      const resizer = clone.querySelector('div.cursor-col-resize') as HTMLElement;
      if (resizer) {
        resizer.style.display = 'none';
      }
      
      // Fix timeline pane - use full scrollWidth
      const clonedTimelinePane = clone.querySelector('[data-gantt-pane="timeline"]') as HTMLElement;
      if (clonedTimelinePane) {
        clonedTimelinePane.style.width = `${TIMELINE_WIDTH}px`;
        clonedTimelinePane.style.minWidth = `${TIMELINE_WIDTH}px`;
        clonedTimelinePane.style.overflow = 'visible';
        clonedTimelinePane.style.flexShrink = '0';

        // Remove sticky positioning from timeline header
        const timelineHeader = clonedTimelinePane.querySelector('.sticky') as HTMLElement;
        if (timelineHeader) {
          timelineHeader.style.position = 'static';
        }
      }
      
      // Hide interactive elements in clone
      const interactiveSelectors = [
        '.cursor-col-resize', // resize handles on bars
        '.cursor-ew-resize',  // resize handles on bars
        '.cursor-crosshair',  // dependency handles
        'button',             // collapse buttons, menu buttons
        '[role="button"]',
        '.hover\\:bg-gray-200',
      ];
      
      interactiveSelectors.forEach(selector => {
        clone.querySelectorAll(selector).forEach((el: Element) => {
          const htmlEl = el as HTMLElement;
          // Hide collapse arrows in timeline area only
          if (selector === 'button' && htmlEl.closest('[style*="border-r"]')) {
            // Keep table buttons visible
            return;
          }
          if (selector === 'button') {
            htmlEl.style.opacity = '0';
            htmlEl.style.pointerEvents = 'none';
          } else {
            htmlEl.style.display = 'none';
          }
        });
      });
      
      // Remove scrollbars
      clone.querySelectorAll('*').forEach((el: Element) => {
        const htmlEl = el as HTMLElement;
        if (htmlEl.style.overflow === 'auto' || htmlEl.classList.contains('overflow-auto')) {
          htmlEl.style.overflow = 'visible';
        }
        htmlEl.style.scrollbarWidth = 'none'; // Firefox
        // Webkit scrollbars
        const style = document.createElement('style');
        style.textContent = '::-webkit-scrollbar { display: none; }';
        if (htmlEl.shadowRoot) {
          htmlEl.shadowRoot.appendChild(style);
        }
      });

      // Show FULL bar labels in the export: remove truncation and let text
      // overflow to the right of the bar instead of being clipped
      clone.querySelectorAll('.truncate').forEach((el: Element) => {
        const htmlEl = el as HTMLElement;
        htmlEl.classList.remove('truncate');
        htmlEl.style.overflow = 'visible';
        htmlEl.style.textOverflow = 'clip';
        htmlEl.style.whiteSpace = 'nowrap';
      });
      // Only inside the timeline: bar containers clip labels with overflow-hidden
      clonedTimelinePane?.querySelectorAll('.overflow-hidden').forEach((el: Element) => {
        (el as HTMLElement).style.overflow = 'visible';
      });

      // Add header
      const header = document.createElement('div');
      header.style.position = 'absolute';
      header.style.top = '0';
      header.style.left = '0';
      header.style.width = '100%';
      header.style.height = `${HEADER_BLOCK_HEIGHT}px`;
      header.style.padding = '20px';
      header.style.backgroundColor = '#ffffff';
      header.style.borderBottom = '2px solid #e5e7eb';
      header.style.boxSizing = 'border-box';
      header.innerHTML = `
        <div style="font-size: 20px; font-weight: bold; margin-bottom: 8px; color: #111827;">
          ${selectedChart?.title || 'Gantt Chart'}
        </div>
        <div style="font-size: 14px; color: #6b7280; display: flex; gap: 20px;">
          <span>Workspace: ${workspaceName || workspaceId}</span>
          <span>Exported: ${new Date().toLocaleDateString()}</span>
          <span>Range: ${minDate} to ${maxDate}</span>
        </div>
      `;

      // Add legend
      const legend = document.createElement('div');
      legend.style.position = 'absolute';
      legend.style.top = `${HEADER_BLOCK_HEIGHT + CONTENT_HEIGHT}px`;
      legend.style.left = '20px';
      legend.style.width = `${totalWidth - 40}px`;
      legend.style.height = `${LEGEND_HEIGHT}px`;
      legend.style.padding = '12px';
      legend.style.backgroundColor = '#ffffff';
      legend.style.borderTop = '1px solid #e5e7eb';
      legend.style.fontSize = '12px';
      legend.style.color = '#374151';
      legend.style.boxSizing = 'border-box';
      
      let legendItems: string[] = [];
      
      if (colorByMode === 'status') {
        legendItems = [
          '<div style="display: flex; align-items: center; gap: 6px;"><div style="width: 12px; height: 12px; border-radius: 50%; background: #94a3b8;"></div><span>Open</span></div>',
          '<div style="display: flex; align-items: center; gap: 6px;"><div style="width: 12px; height: 12px; border-radius: 50%; background: #3b82f6;"></div><span>In Progress</span></div>',
          '<div style="display: flex; align-items: center; gap: 6px;"><div style="width: 12px; height: 12px; border-radius: 50%; background: #22c55e;"></div><span>Completed</span></div>',
          '<div style="display: flex; align-items: center; gap: 6px;"><div style="width: 12px; height: 12px; border-radius: 50%; background: #f59e0b;"></div><span>On Hold</span></div>',
        ];
      } else if (colorByMode === 'assignee') {
        // Collect both workspace members (assigneeId) and chart team members (assignee string)
        const workspaceAssignees = Array.from(new Set(filteredTasks.map(t => t.assigneeId).filter(Boolean)));
        const teamAssignees = Array.from(new Set(
          filteredTasks
            .filter(t => t.assignee && !t.assigneeId) // Only team members without workspace link
            .map(t => t.assignee)
        ));
        
        const assigneeColors = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899'];
        let colorIndex = 0;
        
        legendItems = [];
        
        // Add workspace members first
        workspaceAssignees.slice(0, 6 - teamAssignees.length).forEach((assigneeId) => {
          const member = members.find(m => m._id === assigneeId);
          if (member) {
            legendItems.push(
              `<div style="display: flex; align-items: center; gap: 6px;"><div style="width: 12px; height: 12px; border-radius: 50%; background: ${assigneeColors[colorIndex % assigneeColors.length]};"></div><span>${member.name}</span></div>`
            );
            colorIndex++;
          }
        });
        
        // Add team members
        teamAssignees.slice(0, 6 - legendItems.length).forEach((name) => {
          legendItems.push(
            `<div style="display: flex; align-items: center; gap: 6px;"><div style="width: 12px; height: 12px; border-radius: 50%; background: ${assigneeColors[colorIndex % assigneeColors.length]};"></div><span>${name}</span></div>`
          );
          colorIndex++;
        });
      } else {
        // Task color mode
        legendItems = [
          '<div style="display: flex; align-items: center; gap: 6px;"><div style="width: 12px; height: 12px; border-radius: 2px; background: #3b82f6;"></div><span>Task</span></div>',
        ];
      }
      
      legendItems.push('<div style="display: flex; align-items: center; gap: 6px;"><div style="width: 0; height: 0; border-left: 6px solid transparent; border-right: 6px solid transparent; border-bottom: 10px solid #3b82f6;"></div><span>Milestone</span></div>');
      
      legend.innerHTML = `<div style="font-weight: 600; margin-bottom: 8px;">Legend:</div><div style="display: flex; gap: 16px; flex-wrap: wrap;">${legendItems.join('')}</div>`;

      wrapper.appendChild(header);
      wrapper.appendChild(clone);
      wrapper.appendChild(legend);
      document.body.appendChild(wrapper);

      // Diagnostics: prove the export node has real layout before capture
      console.log('[GANTT-EXPORT] wrapper', {
        scrollWidth: wrapper.scrollWidth,
        scrollHeight: wrapper.scrollHeight,
        clientWidth: wrapper.clientWidth,
        clientHeight: wrapper.clientHeight,
        children: wrapper.children.length,
        totalWidth,
        totalHeight,
      });

      // Wait for rendering
      await new Promise(resolve => requestAnimationFrame(resolve));
      await new Promise(resolve => requestAnimationFrame(resolve));
      await document.fonts.ready;
      // Wait for any images (avatars) inside the clone to finish loading
      await Promise.all(
        Array.from(wrapper.querySelectorAll('img')).map(
          (img) =>
            img.complete
              ? Promise.resolve()
              : new Promise((resolve) => {
                  img.addEventListener('load', resolve, { once: true });
                  img.addEventListener('error', resolve, { once: true });
                })
        )
      );

      // White background for export regardless of theme
      const backgroundColor = '#ffffff';

      // Warm-up call
      await toPng(wrapper, {
        pixelRatio: 1,
        backgroundColor,
        width: totalWidth,
        height: totalHeight,
        cacheBust: true,
        skipFonts: true,
        imagePlaceholder: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="32" height="32"%3E%3C/svg%3E',
      }).catch(() => null);

      // Actual capture with auto-scaling
      let scale = 2;
      let dataUrl: string | null = null;
      
      while (scale >= 0.5 && !dataUrl) {
        try {
          dataUrl = await toPng(wrapper, {
            pixelRatio: scale,
            backgroundColor,
            width: totalWidth,
            height: totalHeight,
            cacheBust: true,
            skipFonts: true,
            imagePlaceholder: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="32" height="32"%3E%3C/svg%3E',
          });
        } catch (error: any) {
          if (error.message?.includes('canvas') && scale > 0.5) {
            scale -= 0.5;
          } else {
            throw error;
          }
        }
      }

      if (!dataUrl) {
        throw new Error("Failed to generate image");
      }

      // Validate the PNG isn't blank: sample pixels on a canvas
      const isBlank = await new Promise<boolean>((resolve) => {
        const img = new Image();
        img.onload = () => {
          try {
            const canvas = document.createElement('canvas');
            const size = 64;
            canvas.width = size;
            canvas.height = size;
            const ctx = canvas.getContext('2d');
            if (!ctx) return resolve(false);
            ctx.drawImage(img, 0, 0, size, size);
            const { data } = ctx.getImageData(0, 0, size, size);
            let nonWhite = 0;
            for (let i = 0; i < data.length; i += 4) {
              // Count pixels that are clearly not near-white
              if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) nonWhite++;
            }
            resolve(nonWhite === 0);
          } catch {
            resolve(false); // can't verify -> don't block the download
          }
        };
        img.onerror = () => resolve(false);
        img.src = dataUrl;
      });

      if (isBlank) {
        console.error('[GANTT-EXPORT] Generated image is blank', {
          totalWidth,
          totalHeight,
          scrollWidth: wrapper.scrollWidth,
          scrollHeight: wrapper.scrollHeight,
        });
        throw new Error("Export failed, please try again");
      }

      // Restore scroll
      tableContainer.scrollLeft = originalScrollLeft;
      tableContainer.scrollTop = originalScrollTop;

      return { dataUrl, width: totalWidth, height: totalHeight };
    } finally {
      if (wrapper && document.body.contains(wrapper)) {
        document.body.removeChild(wrapper);
      }
    }
  };

  const handleExportPNG = async () => {
    if (isExporting) return;
    
    setIsExporting(true);
    
    try {
      const { dataUrl } = await captureGanttChart();
      
      const today = new Date().toISOString().split('T')[0];
      const chartSlug = (selectedChart?.title || 'chart').replace(/[^\w\-]+/g, '-');
      const fileName = `${chartSlug}-gantt-${today}.png`;
      const link = document.createElement("a");
      link.download = fileName;
      link.href = dataUrl;
      link.click();

      toast.success("Gantt exported as PNG");
    } catch (error: any) {
      toast.error(error.message || "Failed to export PNG");
      console.error("PNG export error:", error);
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportPDF = async () => {
    if (isExporting) return;
    
    setIsExporting(true);
    
    try {
      const { dataUrl, width, height } = await captureGanttChart();
      
      // Create PDF in landscape with size matching image aspect ratio
      const aspectRatio = width / height;
      const pdfWidth = 297; // A4 landscape width in mm
      const pdfHeight = pdfWidth / aspectRatio;
      
      const pdf = new jsPDF({
        orientation: 'landscape',
        unit: 'mm',
        format: [pdfWidth, pdfHeight]
      });
      
      pdf.addImage(dataUrl, 'PNG', 0, 0, pdfWidth, pdfHeight);
      
      const today = new Date().toISOString().split('T')[0];
      const chartSlug = (selectedChart?.title || 'chart').replace(/[^\w\-]+/g, '-');
      const fileName = `${chartSlug}-gantt-${today}.pdf`;
      pdf.save(fileName);

      toast.success("Gantt exported as PDF");
    } catch (error: any) {
      toast.error(error.message || "Failed to export PDF");
      console.error("PDF export error:", error);
    } finally {
      setIsExporting(false);
    }
  };

  const handleZoomIn = () => {
    setCustomDayWidth(null); // Clear custom width
    if (zoomLevel === "months") setZoomLevel("weeks");
    else if (zoomLevel === "weeks") setZoomLevel("days");
  };

  const handleZoomOut = () => {
    setCustomDayWidth(null); // Clear custom width
    if (zoomLevel === "days") setZoomLevel("weeks");
    else if (zoomLevel === "weeks") setZoomLevel("months");
  };

  const handleZoomToFit = () => {
    if (filteredTasks.length === 0) {
      setCustomDayWidth(null);
      setZoomLevel("months");
      return;
    }

    // Calculate project date range from filtered tasks
    let minDate = filteredTasks[0].startDate;
    let maxDate = filteredTasks[0].endDate;

    filteredTasks.forEach((task) => {
      if (task.startDate < minDate) minDate = task.startDate;
      if (task.endDate > maxDate) maxDate = task.endDate;
    });

    // Add small padding
    const start = new Date(minDate);
    const end = new Date(maxDate);
    start.setDate(start.getDate() - 3);
    end.setDate(end.getDate() + 3);

    const daysDiff = Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
    
    // Get actual timeline container width from ref (approximate as 50% of window minus some padding)
    // Timeline gets remaining width after split
    const timelineWidth = (window.innerWidth * (100 - splitPosition) / 100) - 40; // minus scrollbar/padding
    
    // Calculate required day width
    const calculatedDayWidth = timelineWidth / daysDiff;
    
    // Apply minimum of 4px per day for usability
    const finalDayWidth = Math.max(4, calculatedDayWidth);
    
    setCustomDayWidth(finalDayWidth);
    // Don't change zoomLevel so dropdown still shows current level
  };

  const handleChartsChange = () => {
    fetchCharts(true);
  };

  const handleWizardComplete = async (answers: PromptAnswers) => {
    if (!selectedChart) return;

    try {
      const generated = generateProject(answers);
      
      // Schedule the project to get proper sequential dates based on dependencies
      const scheduled = scheduleProject(generated);

      const generatedTasks: GanttTask[] = scheduled.tasks.map((t: any, idx: number) => {
        // Convert numeric day values to YYYY-MM-DD strings
        const startDate = formatDay(t.startDay);
        const endDate = formatDay(Math.max(t.endDay - 1, t.startDay)); // endDay is exclusive, so -1 for inclusive end
        
        return {
          _id: `task-${Date.now()}-${idx}`,
          name: t.name,
          phase: t.phase || "Phase 1",
          assignee: t.assignee || "",
          startDate: startDate,
          endDate: endDate,
          duration: t.duration,
          progress: t.progress || 0,
          dependsOn: t.dependsOn || [],
          parentId: t.parent,
          order: idx,
          status: "not-started",
          isMilestone: t.isMilestone || false,
        };
      });

      await api.put(`/gantt/${selectedChart._id}`, {
        title: generated.name,
        skipWeekends: generated.skipWeekends,
        teamMembers: answers.team,
        tasks: generatedTasks.map((task) => ({
          id: task._id,
          name: task.name,
          phase: task.phase,
          assignee: task.assignee,
          start: task.startDate,
          end: task.endDate,
          duration: task.duration,
          progress: task.progress,
          dependsOn: task.dependsOn,
          parent: task.parentId,
          order: task.order,
          status: task.status,
          isMilestone: task.isMilestone,
        })),
      });

      setShowWizard(false);
      toast.success("Gantt chart generated");
      starterCreatedRef.current.add(selectedChart._id);
      await fetchCharts(true);
    } catch (error: any) {
      toast.error(error.response?.data?.message || "Failed to generate chart");
    }
  };

  const handlePdfUpload = async () => {
    if (!pdfFile || !selectedChart) return;

    setIsUploading(true);
    try {
      const formData = new FormData();
      formData.append("pdf", pdfFile);

      const res = await api.post(
        `/gantt/${selectedChart._id}/upload-pdf?workspaceId=${workspaceId}`,
        formData,
        { headers: { "Content-Type": "multipart/form-data" } }
      );

      toast.success(`Imported ${res.data.tasks?.length || 0} tasks from PDF`);
      setShowPdfUpload(false);
      setPdfFile(null);
      starterCreatedRef.current.add(selectedChart._id);
      await fetchCharts(true);
    } catch (error: any) {
      toast.error(error.response?.data?.message || "Failed to import PDF");
    } finally {
      setIsUploading(false);
    }
  };

  if (isLoading) {
    return (
      <div className="h-screen flex items-center justify-center">
        <Skeleton className="h-10 w-[300px]" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="h-screen flex items-center justify-center">
        <Card className="p-6 max-w-md">
          <div className="text-center space-y-4">
            <div className="text-red-600 font-semibold">Error Loading Gantt Charts</div>
            <p className="text-sm text-muted-foreground">{loadError}</p>
            <Button onClick={() => fetchCharts()} variant="outline">
              Retry
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  if (charts.length === 0) {
    return (
      <div className="container mx-auto p-6 space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-3xl font-bold tracking-tight">Gantt Charts</h1>
            <p className="text-muted-foreground mt-1">
              Professional project planning with task tables and timelines
            </p>
          </div>
        </div>

        <Card className="p-12">
          <div className="flex flex-col items-center justify-center text-center space-y-6 max-w-lg mx-auto">
            <div className="rounded-full bg-primary/10 p-4">
              <Calendar className="h-12 w-12 text-primary" />
            </div>
            <div className="space-y-2">
              <h2 className="text-2xl font-semibold">Create Your First Gantt Chart</h2>
              <p className="text-muted-foreground">
                Start by creating a new chart to manage your project timeline
              </p>
            </div>
            <GanttChartManager
              workspaceId={workspaceId}
              charts={charts}
              selectedChartId={selectedChartId}
              onSelectChart={setSelectedChartId}
              onChartsChange={handleChartsChange}
            />
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="h-screen flex flex-col overflow-hidden">
      {/* Header */}
      <div className="border-b bg-white px-6 py-3 flex-shrink-0">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <h1 className="text-xl font-bold">Gantt Chart</h1>
            <GanttChartManager
              workspaceId={workspaceId}
              charts={charts}
              selectedChartId={selectedChartId}
              onSelectChart={(id) => {
                setSelectedChartId(id);
                starterCreatedRef.current.delete(id || "");
              }}
              onChartsChange={handleChartsChange}
            />
            
            {/* Link to Space Badge */}
            {selectedChart?.linkedSpace && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button className="flex items-center gap-1.5 px-2 py-1 text-xs bg-blue-50 text-blue-700 dark:bg-blue-900/20 dark:text-blue-400 rounded-md hover:bg-blue-100 dark:hover:bg-blue-900/30 transition-colors">
                    <span className="font-medium">
                      {linkedSpaceName ? `Linked to ${linkedSpaceName}` : "Linked to Space"}
                    </span>
                    <ChevronDown className="h-3 w-3" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onClick={handleOpenInSpace}>
                    Open in Space
                  </DropdownMenuItem>
                  {isWorkspaceAdmin && (
                    <>
                      <DropdownMenuItem onClick={handleSyncNow} disabled={isSyncing}>
                        {isSyncing ? "Syncing..." : "Sync now"}
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={handleOpenLinkDialog}>
                        Change Link
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={handleUnlink} className="text-red-600">
                        Unlink
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>

          {saveStatus !== "idle" && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              {saveStatus === "saving" ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Saving...
                </>
              ) : (
                <>
                  <Check className="h-4 w-4 text-green-600" />
                  Saved
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {selectedChart && (
        <>
          {/* Toolbar */}
          <div className="border-b bg-white px-6 py-2 flex-shrink-0">
            {roleCheckFailed && (
              <div className="mb-2 text-xs text-yellow-600 bg-yellow-50 px-2 py-1 rounded">
                Unable to verify permissions. Viewing in read-only mode.
              </div>
            )}
            <div className="flex items-center gap-2">
              {!isReadOnly && !isWorkspaceAdmin && (
                <span
                  className="text-xs text-gray-500 bg-gray-100 px-2 py-1 rounded"
                  title={canEditTasks ? undefined : "You have view-only access"}
                >
                  {canEditTasks ? "Showing your tasks only" : "View only — showing your tasks"}
                </span>
              )}
              {!isReadOnly && isWorkspaceAdmin && (
                <>
                  <Button onClick={() => handleTaskAdd()} size="sm" className="gap-1.5 h-8">
                    <Plus className="h-3.5 w-3.5" />
                    Add Task
                  </Button>

                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="outline" size="sm" className="gap-1.5 h-8">
                        <FileUp className="h-3.5 w-3.5" />
                        Import
                        <ChevronDown className="h-3 w-3" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      <DropdownMenuItem onClick={() => setShowPdfUpload(true)}>
                        <FileUp className="h-4 w-4 mr-2" />
                        Import from PDF
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => setShowWizard(true)}>
                        <Sparkles className="h-4 w-4 mr-2" />
                        Gantt Wizard
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>

                  <div className="h-6 w-px bg-gray-200 mx-1"></div>
                </>
              )}

              <Button onClick={handleExpandAll} variant="ghost" size="sm" className="h-8">
                <Maximize2 className="h-3.5 w-3.5 mr-1.5" />
                Expand All
              </Button>

              <Button onClick={handleCollapseAll} variant="ghost" size="sm" className="h-8">
                <Minimize2 className="h-3.5 w-3.5 mr-1.5" />
                Collapse All
              </Button>
              
              {/* Link to Space Button */}
              {!selectedChart?.linkedSpace && isWorkspaceAdmin && (
                <Button onClick={handleOpenLinkDialog} variant="outline" size="sm" className="gap-1.5 h-8 ml-2">
                  <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
                  </svg>
                  Link to Space
                </Button>
              )}

              <div className="h-6 w-px bg-gray-200 mx-1"></div>

              <div className="relative">
                <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
                <Input
                  placeholder="Search tasks..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="h-8 pl-7 pr-3 w-48 text-sm"
                />
              </div>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-1.5 h-8">
                    Filter: {statusFilter === "all" ? "All" : statusFilter === "in-progress" ? "In Progress" : "Completed"}
                    <ChevronDown className="h-3 w-3" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onClick={() => setStatusFilter("all")}>All</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setStatusFilter("in-progress")}>In Progress</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setStatusFilter("completed")}>Completed</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              <div className="h-6 w-px bg-gray-200 mx-1"></div>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-1.5 h-8">
                    Zoom: {zoomLevel === "days" ? "Days" : zoomLevel === "weeks" ? "Weeks" : "Months"}
                    <ChevronDown className="h-3 w-3" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onClick={() => { setZoomLevel("days"); setCustomDayWidth(null); }}>Days</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => { setZoomLevel("weeks"); setCustomDayWidth(null); }}>Weeks</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => { setZoomLevel("months"); setCustomDayWidth(null); }}>Months</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              <Button
                onClick={handleZoomIn}
                variant="outline"
                size="sm"
                className="h-8 w-8 p-0"
                disabled={zoomLevel === "days"}
                title="Zoom In"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </Button>

              <Button
                onClick={handleZoomOut}
                variant="outline"
                size="sm"
                className="h-8 w-8 p-0"
                disabled={zoomLevel === "months"}
                title="Zoom Out"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </Button>

              <Button
                onClick={handleZoomToFit}
                variant="outline"
                size="sm"
                className="h-8 w-8 p-0"
                title="Zoom to Fit"
              >
                <Maximize className="h-3.5 w-3.5" />
              </Button>

              <Button
                onClick={() => {
                  if (scrollContainerRef.current) {
                    scrollContainerRef.current.scrollTop = 0;
                  }
                }}
                variant="outline"
                size="sm"
                className="h-8"
              >
                Today
              </Button>

              <div className="h-6 w-px bg-gray-200 mx-1"></div>

              {/* Color Theme Dropdown */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-1.5 h-8" disabled={isReadOnly}>
                    <Palette className="h-3.5 w-3.5" />
                    {COLOR_THEMES.find(t => t.id === colorTheme)?.name || 'Theme'}
                    <ChevronDown className="h-3 w-3" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  {COLOR_THEMES.map(theme => (
                    <DropdownMenuItem 
                      key={theme.id}
                      onClick={() => handleColorThemeChange(theme.id)}
                    >
                      <div className="flex items-center gap-2">
                        <div className="flex gap-0.5">
                          {theme.colors.slice(0, 3).map((color, i) => (
                            <div 
                              key={i}
                              className="w-3 h-3 rounded-sm"
                              style={{ backgroundColor: color }}
                            />
                          ))}
                        </div>
                        {theme.name}
                      </div>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>

              {/* Color By Dropdown */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-1.5 h-8">
                    Color by: {colorByMode === 'task' ? 'Task' : colorByMode === 'status' ? 'Status' : 'Assignee'}
                    <ChevronDown className="h-3 w-3" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onClick={() => handleColorByChange('task')}>
                    Task
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => handleColorByChange('status')}>
                    Status
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => handleColorByChange('assignee')}>
                    Assignee
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-1.5 h-8" disabled={isExporting}>
                    {isExporting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    {isExporting ? "Exporting..." : "Export"}
                    <ChevronDown className="h-3 w-3" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onClick={handleExportPNG} disabled={isExporting}>
                    <Download className="h-4 w-4 mr-2" />
                    Export as PNG
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={handleExportPDF} disabled={isExporting}>
                    <Download className="h-4 w-4 mr-2" />
                    Export as PDF
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={handleExportCSV} disabled={isExporting}>
                    <Download className="h-4 w-4 mr-2" />
                    Export as CSV
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          {/* Gantt Chart Area */}
          <div className="flex-1 flex overflow-hidden" style={{ height: "calc(100vh - 112px)" }} data-gantt-area>
            {/* Task Table */}
            <div data-gantt-pane="table" style={{ width: `${splitPosition}%` }} className="flex flex-col border-r border-gray-200">
              <GanttTaskTable
                tasks={filteredTasks}
                members={members}
                onTaskUpdate={handleTaskUpdate}
                onTaskAdd={handleTaskAdd}
                onTaskDelete={handleTaskDelete}
                onTaskDuplicate={handleTaskDuplicate}
                scrollContainerRef={scrollContainerRef}
                isReadOnly={chartReadOnly}
                canManageTasks={isWorkspaceAdmin}
              />
            </div>

            {/* Resizer */}
            <div
              className="w-1 bg-gray-200 dark:bg-gray-700 hover:bg-blue-500 cursor-col-resize flex-shrink-0 transition-colors"
              onMouseDown={(e) => {
                e.preventDefault();
                const startX = e.clientX;
                const startWidth = splitPosition;

                const handleMouseMove = (e: MouseEvent) => {
                  const delta = e.clientX - startX;
                  const containerWidth = window.innerWidth;
                  const newWidth = startWidth + (delta / containerWidth) * 100;
                  const clampedWidth = Math.max(20, Math.min(80, newWidth));
                  setSplitPosition(clampedWidth);
                };

                const handleMouseUp = () => {
                  window.removeEventListener("mousemove", handleMouseMove);
                  window.removeEventListener("mouseup", handleMouseUp);
                  
                  // Save to localStorage
                  if (selectedChartId) {
                    try {
                      localStorage.setItem(`gantt-split-${selectedChartId}`, splitPosition.toString());
                    } catch (e) {
                      // localStorage might be blocked, ignore
                    }
                  }
                };

                window.addEventListener("mousemove", handleMouseMove);
                window.addEventListener("mouseup", handleMouseUp);
              }}
            ></div>

            {/* Timeline */}
            <div data-gantt-pane="timeline" style={{ width: `${100 - splitPosition}%` }} className="flex flex-col overflow-hidden">
              <GanttTimeline
                tasks={filteredTasks}
                members={members}
                zoomLevel={zoomLevel}
                customDayWidth={customDayWidth}
                onTaskUpdate={handleTaskUpdate}
                scrollContainerRef={scrollContainerRef}
                isReadOnly={chartReadOnly}
                colorTheme={colorTheme}
                colorByMode={colorByMode}
              />
            </div>
          </div>
        </>
      )}

      {/* PDF Upload Dialog */}
      <Dialog open={showPdfUpload} onOpenChange={setShowPdfUpload}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Import from PDF</DialogTitle>
            <DialogDescription>
              Upload a project schedule PDF to automatically extract tasks
            </DialogDescription>
          </DialogHeader>
          <div className="py-4">
            <input
              type="file"
              accept=".pdf"
              onChange={(e) => setPdfFile(e.target.files?.[0] || null)}
              className="block w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded file:border-0 file:text-sm file:font-semibold file:bg-primary file:text-primary-foreground hover:file:bg-primary/90"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowPdfUpload(false)}>
              Cancel
            </Button>
            <Button onClick={handlePdfUpload} disabled={!pdfFile || isUploading}>
              {isUploading ? "Uploading..." : "Import"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation */}
      <Dialog open={!!showDeleteTaskDialog} onOpenChange={() => setShowDeleteTaskDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Task</DialogTitle>
            <DialogDescription>
              This will delete the task and all its subtasks. This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          {showDeleteTaskDialog?.hasLinkedTask && (
            <div className="py-2">
              <div className="flex items-start space-x-2 p-3 bg-blue-50 dark:bg-blue-900/20 rounded-md">
                <input
                  type="checkbox"
                  id="deleteSpaceTask"
                  checked={deleteSpaceTaskToo}
                  onChange={(e) => setDeleteSpaceTaskToo(e.target.checked)}
                  className="h-4 w-4 mt-0.5 rounded border-gray-300"
                />
                <label htmlFor="deleteSpaceTask" className="text-sm flex-1">
                  <span className="font-medium">Also delete the linked Space task</span>
                  <p className="text-xs text-muted-foreground mt-1">
                    This task is synced to a Space. Check this to delete it from both places.
                  </p>
                </label>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowDeleteTaskDialog(null)}>
              Cancel
            </Button>
            <Button onClick={confirmDeleteTask} variant="destructive">
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Gantt Wizard Dialog */}
      {showWizard && (
        <div className="fixed inset-0 bg-background/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <Card className="w-full max-w-4xl max-h-[90vh] overflow-y-auto p-6">
            <GanttWizard onComplete={handleWizardComplete} onCancel={() => setShowWizard(false)} />
          </Card>
        </div>
      )}
      
      {/* Link to Space Dialog */}
      <Dialog open={showLinkDialog} onOpenChange={setShowLinkDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Link to Space</DialogTitle>
            <DialogDescription>
              Connect this Gantt chart to a Space to sync tasks
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            {spaces.length === 0 ? (
              <div className="text-center py-8 space-y-4">
                <p className="text-sm text-muted-foreground">
                  No Spaces found in this workspace
                </p>
                <Button onClick={() => window.location.href = `/workspace/${workspaceId}/spaces`}>
                  Create a Space
                </Button>
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  <label className="text-sm font-medium">Select Space</label>
                  <Select value={selectedSpaceId} onValueChange={(value) => {
                    setSelectedSpaceId(value);
                    setSelectedListId("");
                    fetchSpaceLists(value);
                  }}>
                    <SelectTrigger>
                      <SelectValue placeholder="Choose a Space" />
                    </SelectTrigger>
                    <SelectContent>
                      {spaces.map((space) => (
                        <SelectItem key={space._id} value={space._id}>
                          {space.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {selectedSpaceId && (
                  <div className="space-y-2">
                    <label className="text-sm font-medium">Select List</label>
                    {spaceLists.length === 0 ? (
                      <p className="text-sm text-muted-foreground py-2">
                        No Lists found in this Space
                      </p>
                    ) : (
                      <Select value={selectedListId} onValueChange={setSelectedListId}>
                        <SelectTrigger>
                          <SelectValue placeholder="Choose a List" />
                        </SelectTrigger>
                        <SelectContent>
                          {spaceLists.map((list) => (
                            <SelectItem key={list._id} value={list._id}>
                              {list.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </div>
                )}

                <div className="flex items-center space-x-2 pt-2">
                  <input
                    type="checkbox"
                    id="syncEnabled"
                    checked={syncEnabled}
                    onChange={(e) => setSyncEnabled(e.target.checked)}
                    className="h-4 w-4 rounded border-gray-300"
                  />
                  <label htmlFor="syncEnabled" className="text-sm">
                    Sync future changes automatically
                  </label>
                </div>
              </>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowLinkDialog(false)}>
              Cancel
            </Button>
            {spaces.length > 0 && (
              <Button onClick={handleLinkToSpace} disabled={!selectedSpaceId || !selectedListId || isLinking}>
                {isLinking ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    Linking...
                  </>
                ) : (
                  "Link"
                )}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
