# Third-party notices

2Garmin is licensed under the GNU General Public License v3.0 or later (see
[LICENSE](LICENSE)). It combines and ports code from the projects below.

## mywhoosh2garmin

By Peter Gee — GPL-3.0. The predecessor of 2Garmin's MyWhoosh support; its
repository has been removed now that 2Garmin replaces it. The MyWhoosh client, the FIT fixes (session averages, temperature stripping,
device identity) and the Garmin SSO/upload client were ported from its Go code.

## strava-activities-bulk-exporter-for-garmin-connect

Peter Gee's fork (since removed; 2Garmin replaces it) of
<https://github.com/ZeanQin/strava-activities-bulk-exporter-for-garmin-connect>
by Zean Qin — MIT License.

The Strava login/export approach, the TCX → FIT converter (itself ported from
Coxswain2Fit / fitconverter), the sport-type table and the Electron Strava
driver were ported from this project.

```
MIT License

Copyright (c) Zean Qin and contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Other references

- [garth](https://github.com/matin/garth) by matin — Garmin SSO authentication flow.
- [Garmin FIT SDK](https://developer.garmin.com/fit/) — FIT protocol and profile.

## Trademarks

Garmin, Garmin Connect, MyWhoosh, SmartRow and Strava are trademarks of their
respective owners. Their logos are included only to identify the services
2Garmin works with. 2Garmin is not affiliated with or endorsed by them.
