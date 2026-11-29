import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

// An action takes a column of its own at the inline end, so a label of any
// length is laid out beside the text rather than over it; under 24rem of alert
// (a phone, a narrow card) that column would starve the text, so a labelled
// action drops under the description instead, while an icon button — a
// dismiss, a copy — keeps its corner. The alert is a size container only when
// it holds an action, so an alert sized by its content still has a width.
const alertVariants = cva(
  "group/alert relative grid w-full grid-cols-[1fr] gap-0.5 rounded-lg border px-2.5 py-2 text-start text-sm has-data-[slot=alert-action]:@container/alert has-data-[slot=alert-action]:gap-x-2 has-[>svg]:grid-cols-[auto_1fr] has-[>svg]:gap-x-2 *:[svg]:row-span-2 *:[svg]:translate-y-0.5 *:[svg]:text-current *:[svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-card text-card-foreground",
        destructive:
          "bg-card text-destructive *:data-[slot=alert-description]:text-destructive/90 *:[svg]:text-current",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Alert({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      data-variant={variant}
      // A failure interrupts; a notice waits for a pause in the reading — the
      // split Banner makes. A caller's own role wins, `undefined` included,
      // for a notice that was on the page before the reader arrived.
      role={variant === "destructive" ? "alert" : "status"}
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  )
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn(
        "font-medium group-has-[>svg]/alert:col-start-2 [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

function AlertDescription({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        "text-sm text-balance text-muted-foreground md:text-pretty [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground [&_p:not(:last-child)]:mb-4",
        className
      )}
      {...props}
    />
  )
}

function AlertAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-action"
      className={cn(
        // Beside the text: the column after it, from the title's line down.
        "col-start-2 row-span-2 row-start-1 ms-1 flex flex-wrap items-center gap-1.5 self-start justify-self-end group-has-[>svg]/alert:col-start-3",
        // Under it, in the text's own column, when the alert is narrow and
        // the action has a label (Button writes its size to data-size).
        "@max-sm/alert:not-has-[>[data-size^=icon]]:col-start-1 @max-sm/alert:not-has-[>[data-size^=icon]]:row-span-1 @max-sm/alert:not-has-[>[data-size^=icon]]:row-start-auto @max-sm/alert:not-has-[>[data-size^=icon]]:ms-0 @max-sm/alert:not-has-[>[data-size^=icon]]:mt-1.5 @max-sm/alert:not-has-[>[data-size^=icon]]:justify-self-start @max-sm/alert:not-has-[>[data-size^=icon]]:group-has-[>svg]/alert:col-start-2",
        className
      )}
      {...props}
    />
  )
}

export { Alert, AlertTitle, AlertDescription, AlertAction }
