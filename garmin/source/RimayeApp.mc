import Toybox.Application;
import Toybox.Communications;
import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Math;
import Toybox.PersistedContent;
import Toybox.Position;
import Toybox.System;
import Toybox.WatchUi;

// Where the lines come from. For a try against a server on this computer: "http://127.0.0.1:8787".
const SERVER = "https://versant.quentinvedrenne.com";

class RimayeApp extends Application.AppBase {
    function initialize() {
        AppBase.initialize();
    }

    function getInitialView() as [WatchUi.Views] or [WatchUi.Views, WatchUi.InputDelegates] {
        var screen = new Screen();
        screen.locate();
        return [screen, new Buttons(screen)];
    }
}

// The one screen: a sentence saying where things stand, while the watch finds where it is, asks for the lines
// around, and gets the one picked. The watch's own navigation does the rest: this app draws no map.
class Screen extends WatchUi.View {
    private var _text as String = "";

    function initialize() {
        View.initialize();
    }

    function onUpdate(dc as Graphics.Dc) as Void {
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_BLACK);
        dc.clear();
        // A text area breaks its lines and takes the largest of these fonts that fits a round screen.
        var area = new WatchUi.TextArea({
            :text => _text,
            :color => Graphics.COLOR_WHITE,
            :font => [Graphics.FONT_SMALL, Graphics.FONT_TINY, Graphics.FONT_XTINY],
            :justification => Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER,
            :locX => WatchUi.LAYOUT_HALIGN_CENTER,
            :locY => WatchUi.LAYOUT_VALIGN_CENTER,
            :width => dc.getWidth() * 7 / 10,
            :height => dc.getHeight() * 6 / 10
        });
        area.draw(dc);
    }

    function say(id) as Void {
        show(WatchUi.loadResource(id) as String);
    }

    function show(text as String) as Void {
        _text = text;
        WatchUi.requestUpdate();
    }

    // The phone carries every request: without it nothing can be asked.
    function fail(code as Number) as Void {
        if (code == Communications.BLE_CONNECTION_UNAVAILABLE) {
            say(Rez.Strings.NoPhone);
        } else {
            show((WatchUi.loadResource(Rez.Strings.Failed) as String) + " (" + code + ")");
        }
    }

    function locate() as Void {
        say(Rez.Strings.Locating);
        Position.enableLocationEvents(Position.LOCATION_ONE_SHOT, method(:onPosition));
    }

    function onPosition(info as Position.Info) as Void {
        var position = info.position;
        if (position == null) {
            say(Rez.Strings.NoPosition);
            return;
        }
        var at = position.toDegrees();
        var lat = at[0];
        var lon = at[1];
        // About 10 km each way: a degree of longitude shrinks with the latitude.
        var dLat = 0.09;
        var dLon = dLat / Math.cos(Math.toRadians(lat));
        var box = (lon - dLon).format("%.4f") + "," + (lat - dLat).format("%.4f") + ","
            + (lon + dLon).format("%.4f") + "," + (lat + dLat).format("%.4f");
        say(Rez.Strings.Asking);
        Communications.makeWebRequest(
            SERVER + "/api/watch/lines",
            { "bbox" => box, "kind" => "route", "line" => "true" },
            {
                :method => Communications.HTTP_REQUEST_METHOD_GET,
                :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON
            },
            method(:onLines)
        );
    }

    // The answer: { "lines": [{ "doc": "c2c/route/45139", "title": "...", "up": 1250 }, ...] }.
    function onLines(code as Number, data) as Void {
        if (code != 200 || !(data instanceof Dictionary)) {
            fail(code);
            return;
        }
        var lines = data["lines"];
        if (!(lines instanceof Array) || lines.size() == 0) {
            say(Rez.Strings.NoLines);
            return;
        }
        var menu = new WatchUi.Menu2({ :title => WatchUi.loadResource(Rez.Strings.AppName) as String });
        for (var i = 0; i < lines.size(); i++) {
            var line = lines[i] as Dictionary;
            var up = line["up"];
            var climb = up == null ? null : "+" + up + " m";
            menu.addItem(new WatchUi.MenuItem(line["title"] as String, climb, line["doc"] as String, null));
        }
        // What is read once the list is left with BACK.
        say(Rez.Strings.Again);
        WatchUi.pushView(menu, new Lines(self), WatchUi.SLIDE_UP);
    }

    // The line as a GPX file: the watch keeps it with its courses and hands back what it kept.
    function download(doc as String) as Void {
        say(Rez.Strings.Downloading);
        Communications.makeWebRequest(
            SERVER + "/api/doc/" + doc + "/line.gpx",
            null,
            {
                :method => Communications.HTTP_REQUEST_METHOD_GET,
                :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_GPX
            },
            method(:onCourse)
        );
    }

    function onCourse(code as Number, data) as Void {
        if (code != 200 || data == null) {
            fail(code);
            return;
        }
        var course = (data as PersistedContent.Iterator).next();
        if (course == null) {
            fail(code);
            return;
        }
        say(Rez.Strings.Ready);
        // The watch asks whether to leave this app, then opens the course in its own navigation.
        System.exitTo(course.toIntent());
    }
}

// START looks again from where the watch now is.
class Buttons extends WatchUi.BehaviorDelegate {
    private var _screen as Screen;

    function initialize(screen as Screen) {
        BehaviorDelegate.initialize();
        _screen = screen;
    }

    function onSelect() as Boolean {
        _screen.locate();
        return true;
    }
}

// The list of lines: picking one gets its file.
class Lines extends WatchUi.Menu2InputDelegate {
    private var _screen as Screen;

    function initialize(screen as Screen) {
        Menu2InputDelegate.initialize();
        _screen = screen;
    }

    function onSelect(item as WatchUi.MenuItem) as Void {
        WatchUi.popView(WatchUi.SLIDE_DOWN);
        _screen.download(item.getId() as String);
    }
}
