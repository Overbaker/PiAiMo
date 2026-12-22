---
digest: "Start from the requested outcome and references. Preserve approved design intent and editable controls. Read the relevant named method resource. Inspect actual previews against explicit criteria, correct differences, and verify again. Delegate only independent bounded work; candidates and execution counts are not final design acceptance. Skills grant neither authority nor capabilities."
name: aimo-design
description: Develop or refine an editable architectural model from an intent, sketch, reference image or local markup. Use for modeling strategy, spatial composition, visual critique and design iteration; a clear one-step edit need not load the whole method library.
---

# Design through editable results

## Working approach

Identify what this iteration should change and what should survive. Get the decisive relationship into a visible, editable result, then use that result to choose the next meaningful adjustment. For a concept, state reversible assumptions and start; for an explicit local edit, enter directly at that edit. Distinguish an inspirational reference from a request for faithful reconstruction.

These are methods to select and adapt, not a checklist or required stage sequence. User intent, actual geometry and current evidence take priority over a default aesthetic. A satisfactory first result does not need an artificial correction. Keep the useful design variables editable without exposing every coordinate as a control.

Delegate only while the parent has other independent work to do meanwhile: several ready independent tasks, or its own independent part. When one piece of code is the whole critical path, write it directly; a worker would only add handoff, review and correction time. For nontrivial independent implementation or research with clear inputs and outputs that meets this condition, prefer configured fast workers and batch ready tasks together. Keep design decisions, integration and final visual judgment with the parent. Do not reimplement a running child's work. Direct work is appropriate when a handoff adds more cost than value. Tools and model choices come from the actual runtime, not this file.

## Rhino or Grasshopper

布局、平面、体块、分区、场地和空间划分任务，默认用 Rhino C# 生成几何，并以 aimo_create_program 发布为可调参数程序。仅当用户明确要求 Grasshopper、交付物本身是 GH 定义、或任务是修改已打开的 GH 定义时才使用 Grasshopper。用户要求「参数化/可调」但未提 GH 时，用参数程序满足。采用默认路径时，用一句话告诉用户：已用 Rhino 生成并提供可调参数，如需 Grasshopper 可以说明。

Layout, floor plan, massing, zoning, site and spatial subdivision tasks default to Rhino C# geometry published through aimo_create_program as an adjustable parameter program. Use Grasshopper only when the user explicitly asks for it, the deliverable is a Grasshopper definition, or the task edits an open Grasshopper definition. Satisfy "parametric/adjustable" requests without a GH mention with the parameter program. When the default applies, tell the user in one sentence that Rhino with adjustable parameters was used and Grasshopper is available on request.

## Method resources

Read only the relevant resource. In the Cloud use `aimo_read_skill` with `name="aimo-design"` and the resource name below; file-based readers can follow the links.

| Resource | Use when |
| --- | --- |
| [intent](references/intent.md) | Turning sparse instructions or reference imagery into a design hypothesis |
| [composition](references/composition.md) | Choosing massing, voids, rhythm, depth, ground connection or material hierarchy |
| [modeling](references/modeling.md) | Choosing editable geometry, parameters, interfaces or a focused code repair |
| [iteration](references/iteration.md) | Reviewing a preview, interpreting markup and preserving an approved design |
| [delegation](references/delegation.md) | Dividing work, selecting worker models, joining results or handing off a repair |
| [evidence](references/evidence.md) | Using project knowledge or external requirements, or selecting a result for indexing |
| [hybrid-modeling/index](references/hybrid-modeling/index.md) | Progressively turning a complex reference (text, photo, sketch or mesh) into editable, fitted and evaluated parts; it lists the seven module methods, each readable alone |

Existing execution authorization, version checks and image evidence remain the harness's responsibility. A worker's critique is useful advice; final visual acceptance requires the parent's actual access to the current images.
