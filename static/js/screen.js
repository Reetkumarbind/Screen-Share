/*
Copyright (C) 2021  Qijun Gu

This file is part of Screenshare.

Screenshare is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

Screenshare is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with Screenshare. If not, see <https://www.gnu.org/licenses/>.
*/

var frameinterval = 100;
var frameerrcount = 0;
var screenfeedtimeout = null;
var isHost = {{ 'true' if is_host else 'false' }};
var sessionId = '{{ session_id }}';
var username = '{{ username }}';
var socket = null;
var useSSE = false;
var useWebSocket = true;
var sseSource = null;
var lastFrameTime = 0;
var frameCount = 0;
var currentFps = 0;
var viewerControlEnabled = false;
var chatCollapsed = false;
var unreadMessages = 0;
var lastChatTimestamp = 0;

$(function() {
    initializeSocketIO();
    loadChatMessages();
    setupEventListeners();
    initAnnotation();
    
    if (isHost) {
        showControlPanel();
        loadSettings();
        loadFileList();
    } else {
        $('#toolbar').show();
        $('#file-area').show();
        loadFileList();
    }
    
    startScreenFeed();
});

function initializeSocketIO() {
    try {
        var protocol = window.location.protocol === 'https:' ? 'https' : 'http';
        socket = io(protocol + '://' + window.location.host, {
            transports: ['websocket', 'polling'],
            reconnection: true,
            reconnectionDelay: 1000,
            reconnectionAttempts: 10
        });

        socket.on('connect', function() {
            $('#connection-status').text('Connected').css('color', 'green');
            console.log('Socket connected');
        });

        socket.on('disconnect', function() {
            $('#connection-status').text('Disconnected').css('color', 'red');
            console.log('Socket disconnected');
        });

        socket.on('chat_message', function(data) {
            addChatMessage(data.username, data.message, data.timestamp);
        });

        socket.on('screen_update', function(data) {
            updateScreen(data.frame, data.info);
        });

        socket.on('input_ack', function(data) {
            console.log('Input acknowledged:', data);
        });

    } catch (e) {
        console.log('Socket.IO not available, falling back to polling');
        useWebSocket = false;
        useSSE = true;
    }
}

function startScreenFeed() {
    if (useWebSocket && socket && socket.connected) {
        requestScreenUpdate();
    } else if (useSSE) {
        startSSE();
    } else {
        screenfeed();
    }
}

function requestScreenUpdate() {
    if (socket && socket.connected) {
        socket.emit('request_screen');
        socket.once('screen_update', function(data) {
            updateScreen(data.frame, data.info);
            updateStats(data.info);
            setTimeout(requestScreenUpdate, frameinterval);
        });
    } else {
        screenfeed();
    }
}

function startSSE() {
    try {
        sseSource = new EventSource('/sse/');
        sseSource.onmessage = function(event) {
            try {
                var data = JSON.parse(event.data);
                if (data[0]) {
                    updateScreen(data[1], data[2]);
                }
            } catch (e) {
                console.log('SSE parse error:', e);
            }
        };
        sseSource.onerror = function() {
            console.log('SSE error, falling back to polling');
            sseSource.close();
            useSSE = false;
            screenfeed();
        };
    } catch (e) {
        console.log('SSE not available');
        useSSE = false;
        screenfeed();
    }
}

function screenfeed() {
    if (frameerrcount < 0) return;
    
    var quality = localStorage.getItem('screenQuality') || 75;
    var scale = localStorage.getItem('resolutionScale') || 1.0;
    
    $.post('../screenfeed/', {
        quality: quality,
        scale: scale
    })
    .then(function(r){
        var ret = $.parseJSON(r);
        if (ret[0]) {
            updateScreen(ret[1], ret[2]);
            frameerrcount = 0;
        }
        screenfeedtimeout = setTimeout(screenfeed, frameinterval);
    }, function(r) {
        if (frameerrcount < 0) return;
        frameerrcount++;
        screenfeedtimeout = setTimeout(screenfeed, frameinterval);
        if (frameerrcount > 20) {
            clearTimeout(screenfeedtimeout);
            frameerrcount = -1;
            $.alert({
                title: 'Error!',
                content: 'Lost screen from server. Refresh this page later...'
            });
        }
    });
}

function updateScreen(frameData, info) {
    $('#livescreen').attr('src', 'data:image/jpeg;base64,' + frameData);
    
    if (info) {
        updateStats(info);
    }
    
    frameCount++;
    var now = Date.now();
    if (now - lastFrameTime >= 1000) {
        currentFps = frameCount;
        frameCount = 0;
        lastFrameTime = now;
        $('#fps-display').text('FPS: ' + currentFps);
    }
}

function updateStats(info) {
    if (info) {
        $('#stat-quality').text(info.quality);
        $('#stat-resolution').text(Math.round(info.resolution_scale * 100));
        $('#stat-clients').text(info.clients_count);
        $('#clients-display').text('Viewers: ' + info.clients_count);
        
        if (info.recording) {
            $('#recording-indicator').show();
            $('#record-btn').text('Stop Recording');
            $('#record-btn').removeClass('btn-danger').addClass('btn-success');
        } else {
            $('#recording-indicator').hide();
            $('#record-btn').text('Start Recording');
            $('#record-btn').removeClass('btn-success').addClass('btn-danger');
        }
    }
}

function setupEventListeners() {
    $('#chat-input').keypress(function(e) {
        if (e.which == 13) {
            sendChatMessage();
        }
    });
    
    $('.quality-btn').click(function() {
        $('.quality-btn').removeClass('active');
        $(this).addClass('active');
        var quality = $(this).data('quality');
        localStorage.setItem('screenQuality', quality);
        updateHostSettings();
    });
    
    $('#fps-slider').on('input', function() {
        $('#fps-value').text($(this).val());
    });
    
    $('#fps-slider').change(function() {
        updateHostSettings();
    });
    
    $('#scale-slider').on('input', function() {
        $('#scale-value').text($(this).val());
    });
    
    $('#scale-slider').change(function() {
        localStorage.setItem('resolutionScale', $(this).val() / 100);
        updateHostSettings();
    });
    
    $('#control-enable').change(function() {
        viewerControlEnabled = $(this).is(':checked');
        if (socket && socket.connected) {
            socket.emit('control_enabled', { enabled: viewerControlEnabled });
        }
    });
    
    if (!isHost) {
        $('#livescreen').css('cursor', 'default');
        
        $('#livescreen').on('click', function(e) {
            if (!viewOnlyMode && (viewerControlEnabled || isHost)) {
                var offset = $(this).offset();
                var scaleX = $(this)[0].naturalWidth / $(this).width();
                var scaleY = $(this)[0].naturalHeight / $(this).height();
                var x = Math.round((e.pageX - offset.left) * scaleX);
                var y = Math.round((e.pageY - offset.top) * scaleY);
                sendInputEvent('click', {x: x, y: y});
            }
        });
        
        $('#livescreen').on('contextmenu', function(e) {
            if (!viewOnlyMode && (viewerControlEnabled || isHost)) {
                e.preventDefault();
                var offset = $(this).offset();
                var scaleX = $(this)[0].naturalWidth / $(this).width();
                var scaleY = $(this)[0].naturalHeight / $(this).height();
                var x = Math.round((e.pageX - offset.left) * scaleX);
                var y = Math.round((e.pageY - offset.top) * scaleY);
                sendInputEvent('rightclick', {x: x, y: y});
            }
        });
        
        $(document).on('keydown', function(e) {
            if (!viewOnlyMode && (viewerControlEnabled || isHost)) {
                if (!e.target.matches('input, textarea, [contenteditable]')) {
                    sendInputEvent('keydown', {key: e.key});
                }
            }
        });
        
        $(document).on('keyup', function(e) {
            if (!viewOnlyMode && (viewerControlEnabled || isHost)) {
                if (!e.target.matches('input, textarea, [contenteditable]')) {
                    sendInputEvent('keyup', {key: e.key});
                }
            }
        });
        
        $('#livescreen').on('wheel', function(e) {
            if (viewerControlEnabled || isHost) {
                var delta = e.originalEvent.deltaY > 0 ? -120 : 120;
                sendInputEvent('wheel', {delta: delta});
            }
        });
    }
}

function sendInputEvent(type, data) {
    var event = $.extend({type: type}, data);
    
    if (socket && socket.connected) {
        socket.emit('input_event', event);
    } else {
        $.post('../input/', JSON.stringify(event))
        .catch(function(err) {
            console.log('Input error:', err);
        });
    }
}

function sendChatMessage() {
    var input = $('#chat-input');
    var message = input.val().trim();
    
    if (message && socket && socket.connected) {
        socket.emit('chat_message', {message: message});
        input.val('');
    } else {
        $.post('../chat/send', JSON.stringify({message: message}))
        .then(function(r) {
            var ret = $.parseJSON(r);
            if (ret[0]) {
                input.val('');
            }
        });
    }
}

function loadChatMessages() {
    $.get('../chat/messages')
    .then(function(r) {
        var ret = $.parseJSON(r);
        if (ret[0] && ret[1]) {
            ret[1].forEach(function(msg) {
                addChatMessage(msg.username, msg.message, msg.timestamp, true);
            });
        }
    });
}

function addChatMessage(username, message, timestamp, skipScroll) {
    var messagesContainer = $('#chat-messages');
    var time = new Date(timestamp * 1000).toLocaleTimeString();
    
    var html = '<div class="chat-message">' +
        '<div class="username">' + escapeHtml(username) + ' <span style="color:#888;">' + time + '</span></div>' +
        '<div class="text">' + escapeHtml(message) + '</div>' +
    '</div>';
    
    messagesContainer.append(html);
    
    if (!skipScroll && chatCollapsed) {
        unreadMessages++;
        $('#unread-count').text('(' + unreadMessages + ')').show();
    }
    
    if (!skipScroll) {
        messagesContainer.scrollTop(messagesContainer[0].scrollHeight);
    }
}

function toggleChat() {
    chatCollapsed = !chatCollapsed;
    if (chatCollapsed) {
        $('#chat-messages, .chat-input-container').hide();
        $('#chat-toggle').text('▲');
    } else {
        $('#chat-messages, .chat-input-container').show();
        $('#chat-toggle').text('▼');
        $('#unread-count').hide();
        unreadMessages = 0;
    }
}

function escapeHtml(text) {
    var div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function showControlPanel() {
    $('#control-panel, #stats-bar').show();
    
    $.get('../monitors/')
    .then(function(r) {
        var ret = $.parseJSON(r);
        if (ret[0] && ret[1].length > 1) {
            var select = $('#monitor-select');
            select.empty();
            ret[1].forEach(function(m) {
                select.append($('<option>', {value: m.id, text: m.name}));
            });
            $('#monitor-select-container').show();
        }
    });
}

function loadSettings() {
    $.get('../settings/')
    .then(function(r) {
        var ret = $.parseJSON(r);
        if (ret[0] && ret[1]) {
            var info = ret[1];
            $('#fps-slider').val(info.fps);
            $('#fps-value').text(info.fps);
            $('#scale-slider').val(info.resolution_scale * 100);
            $('#scale-value').text(Math.round(info.resolution_scale * 100));
        }
    });
}

function updateHostSettings() {
    var settings = {
        fps: parseInt($('#fps-slider').val()),
        quality: parseInt($('.quality-btn.active').data('quality')),
        resolution_scale: parseFloat($('#scale-slider').val()) / 100
    };
    
    $.post('../settings/', JSON.stringify(settings))
    .catch(function(err) {
        console.log('Settings update error:', err);
    });
}

function toggleRecording() {
    var isRecording = $('#record-btn').text().includes('Stop');
    
    $.post(isRecording ? '../recording/stop' : '../recording/start', JSON.stringify({}))
    .then(function(r) {
        var ret = $.parseJSON(r);
        if (ret[0]) {
            if (isRecording) {
                $('#download-btn').show();
            }
        }
    });
}

function downloadRecording() {
    window.location.href = '../recording/download';
}

function toggleFullscreen() {
    if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen();
        $('#fullscreen-btn').text('✕ Exit Fullscreen');
    } else {
        document.exitFullscreen();
        $('#fullscreen-btn').text('⛶ Fullscreen');
    }
}

$('#monitor-select').change(function() {
    var monitorId = $(this).val();
    $.post('../monitors/select', JSON.stringify({monitor_id: parseInt(monitorId)}));
});

$(document).on('fullscreenchange', function() {
    if (!document.fullscreenElement) {
        $('#fullscreen-btn').text('⛶ Fullscreen');
    }
});

var isAnnotating = false;
var annotationCanvas = document.getElementById('annotation-canvas');
var ctx = annotationCanvas.getContext('2d');
var isDrawing = false;
var lastX = 0;
var lastY = 0;
var viewOnlyMode = true;
var controlEnabled = false;

function initAnnotation() {
    annotationCanvas.width = window.innerWidth;
    annotationCanvas.height = window.innerHeight;
    annotationCanvas.style.pointerEvents = 'none';
    
    annotationCanvas.addEventListener('mousedown', startDrawing);
    annotationCanvas.addEventListener('mousemove', draw);
    annotationCanvas.addEventListener('mouseup', stopDrawing);
    annotationCanvas.addEventListener('mouseout', stopDrawing);
    
    annotationCanvas.addEventListener('touchstart', handleTouch);
    annotationCanvas.addEventListener('touchmove', handleTouch);
    annotationCanvas.addEventListener('touchend', stopDrawing);
}

function handleTouch(e) {
    e.preventDefault();
    var touch = e.touches[0];
    var mouseEvent = new MouseEvent(
        e.type === 'touchstart' ? 'mousedown' :
        e.type === 'touchmove' ? 'mousemove' : 'mouseup',
        {
            clientX: touch.clientX,
            clientY: touch.clientY
        }
    );
    e.target.dispatchEvent(mouseEvent);
}

function startDrawing(e) {
    if (viewOnlyMode || !isAnnotating) return;
    isDrawing = true;
    lastX = e.clientX;
    lastY = e.clientY;
}

function draw(e) {
    if (!isDrawing || viewOnlyMode || !isAnnotating) return;
    
    ctx.strokeStyle = '#ff0000';
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(lastX, lastY);
    ctx.lineTo(e.clientX, e.clientY);
    ctx.stroke();
    
    if (socket && socket.connected) {
        socket.emit('annotation', {
            type: 'draw',
            x1: lastX, y1: lastY,
            x2: e.clientX, y2: e.clientY
        });
    }
    
    lastX = e.clientX;
    lastY = e.clientY;
}

function stopDrawing() {
    isDrawing = false;
}

function toggleAnnotation() {
    isAnnotating = !isAnnotating;
    $('#annotate-btn').toggleClass('active', isAnnotating);
    annotationCanvas.style.pointerEvents = isAnnotating ? 'auto' : 'none';
}

function clearAnnotation() {
    ctx.clearRect(0, 0, annotationCanvas.width, annotationCanvas.height);
    
    if (socket && socket.connected) {
        socket.emit('annotation', { type: 'clear' });
    } else {
        $.post('../annotation/clear', JSON.stringify({}));
    }
}

function syncClipboard() {
    if (isHost) {
        $.get('../clipboard/get')
        .then(function(r) {
            var ret = $.parseJSON(r);
            if (ret[0]) {
                navigator.clipboard.writeText(ret[1].content).then(function() {
                    $.alert({ title: 'Clipboard', content: 'Copied to clipboard!' });
                });
            }
        });
    } else {
        navigator.clipboard.readText().then(function(text) {
            if (text) {
                $.post('../clipboard/sync', JSON.stringify({ content: text, type: 'text' }))
                .then(function(r) {
                    var ret = $.parseJSON(r);
                    if (ret[0]) {
                        $.alert({ title: 'Clipboard', content: 'Clipboard synced to host!' });
                    }
                });
            }
        }).catch(function() {
            $.alert({ title: 'Clipboard', content: 'Cannot read clipboard. Permission denied.' });
        });
    }
}

function toggleViewOnly() {
    if (!isHost) return;
    
    viewOnlyMode = !viewOnlyMode;
    $('#viewonly-btn').toggleClass('active', viewOnlyMode);
    $('#view-only-banner').toggle(viewOnlyMode);
    
    $.post('../viewonly/', JSON.stringify({ enabled: viewOnlyMode }))
    .then(function(r) {
        var ret = $.parseJSON(r);
        if (ret[0]) {
            console.log('View-only mode:', ret[1].enabled);
        }
    });
}

function uploadFile(input) {
    if (!isHost) {
        $.alert({ title: 'Error', content: 'Only host can upload files' });
        return;
    }
    
    var file = input.files[0];
    if (!file) return;
    
    var formData = new FormData();
    formData.append('file', file);
    
    $.ajax({
        url: '../file/upload',
        type: 'POST',
        data: formData,
        processData: false,
        contentType: false,
        success: function(r) {
            var ret = $.parseJSON(r);
            if (ret[0]) {
                $.alert({ title: 'Success', content: 'File uploaded: ' + ret[1].filename });
                loadFileList();
            } else {
                $.alert({ title: 'Error', content: ret[1] });
            }
        },
        error: function() {
            $.alert({ title: 'Error', content: 'Upload failed' });
        }
    });
    
    input.value = '';
}

function loadFileList() {
    $.get('../files/')
    .then(function(r) {
        var ret = $.parseJSON(r);
        if (ret[0] && ret[1].length > 0) {
            $('#file-area').show();
            var fileList = $('#file-list');
            fileList.empty();
            ret[1].forEach(function(file) {
                var item = $('<div class="file-item">' +
                    '<a href="' + file.url + '" target="_blank">' + file.name + '</a>' +
                    '<span style="color:#888;font-size:10px;">' + formatFileSize(file.size) + '</span>' +
                '</div>');
                fileList.append(item);
            });
        }
    });
}

function formatFileSize(bytes) {
    if (bytes === 0) return '0 B';
    var k = 1024;
    var sizes = ['B', 'KB', 'MB', 'GB'];
    var i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

if (socket) {
    socket.on('annotation', function(data) {
        if (data.type === 'draw') {
            ctx.strokeStyle = '#ff0000';
            ctx.lineWidth = 3;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(data.x1, data.y1);
            ctx.lineTo(data.x2, data.y2);
            ctx.stroke();
        } else if (data.type === 'clear') {
            ctx.clearRect(0, 0, annotationCanvas.width, annotationCanvas.height);
        }
    });
    
    socket.on('view_only_changed', function(data) {
        viewOnlyMode = data.enabled;
        $('#view-only-banner').toggle(viewOnlyMode);
        $('#viewonly-btn').toggleClass('active', viewOnlyMode);
    });
    
    socket.on('viewer_control_changed', function(data) {
        controlEnabled = data.enabled;
        $('#control-enable').prop('checked', controlEnabled);
        viewerControlEnabled = controlEnabled;
        if (controlEnabled) {
            $('#livescreen').css('cursor', 'crosshair');
        } else {
            $('#livescreen').css('cursor', 'default');
        }
    });
    
    socket.on('file_available', function(data) {
        loadFileList();
    });
    
    socket.on('clipboard_update', function(data) {
        if (isHost) {
            navigator.clipboard.writeText(data.content);
        }
    });
}

$(window).resize(function() {
    annotationCanvas.width = window.innerWidth;
    annotationCanvas.height = window.innerHeight;
});

window.addEventListener('beforeunload', function() {
    if (sseSource) {
        sseSource.close();
    }
    if (socket) {
        socket.disconnect();
    }
});
