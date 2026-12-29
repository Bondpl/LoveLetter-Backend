import { logEvent, LogSeverity } from "../../src/util/logger";

const mockConsoleLog = jest.spyOn(console, "log");

const writtenLine = (): string => String(mockConsoleLog.mock.calls[0]?.[0]);

const loggedLine = (): unknown => JSON.parse(writtenLine());

describe("logEvent", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    mockConsoleLog.mockImplementation(() => {});
  });

  test.each<[LogSeverity, string]>([
    ["info", "INFO"],
    ["warn", "WARN"],
    ["error", "ERROR"],
  ])(
    "When severity is %s then the logged severity is %s",
    (severity, expectedSeverity) => {
      // Arrange
      const event = "test.event";

      // Act
      logEvent(severity, event);

      // Assert
      expect(loggedLine()).toStrictEqual({
        severity: expectedSeverity,
        event,
      });
    },
  );

  test("When fields are given then they are logged next to the event", () => {
    // Arrange
    const fields = { userId: "user-0001", ok: true };

    // Act
    logEvent("info", "test.event", fields);

    // Assert
    expect(loggedLine()).toStrictEqual({
      severity: "INFO",
      event: "test.event",
      userId: "user-0001",
      ok: true,
    });
  });

  test("When fields contain severity or event keys then the explicit arguments win", () => {
    // Arrange
    const fields = { severity: "DEBUG", event: "overridden" };

    // Act
    logEvent("warn", "test.event", fields);

    // Assert
    expect(loggedLine()).toStrictEqual({
      severity: "WARN",
      event: "test.event",
    });
  });

  test("When the log is written then it is a single line", () => {
    // Arrange
    const fields = { message: "first\nsecond" };

    // Act
    logEvent("error", "test.event", fields);

    // Assert
    expect(writtenLine()).not.toContain("\n");
  });
});
